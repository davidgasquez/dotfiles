use super::{Row, probes::*};
use crate::Status::{Fail, Warn};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::CString,
    path::Path,
};

pub fn load(r: &mut Row) -> Result<()> {
    let stat = value("/proc/stat");
    let cpus = stat
        .lines()
        .filter(|l| l.starts_with("cpu") && l.as_bytes().get(3).is_some_and(u8::is_ascii_digit))
        .count();
    let load = value("/proc/loadavg");
    let mut words = load.split_whitespace();
    let avg = words
        .by_ref()
        .take(3)
        .map(str::parse::<f64>)
        .collect::<Result<Vec<_>, _>>()?;
    ensure!(cpus > 0 && avg.len() == 3, "load unavailable");
    r.data["online_cpus"] = json!(cpus);
    r.data["load_1_5_15"] = json!(avg);
    r.data["load_1_per_cpu"] = json!(avg[0] / cpus as f64);
    r.data["tasks"] = json!(number(
        words
            .next()
            .and_then(|s| s.split_once('/'))
            .context("tasks")?
            .1
    )?);
    r.data["blocked_tasks"] = json!(number(field(&stat, "procs_blocked ")?)?);
    r.data["uptime_seconds"] = json!(number(
        field(&value("/proc/uptime"), "")?
            .split('.')
            .next()
            .context("invalid uptime")?
    )?);
    r.fact(format!("load 1m {} / {cpus} CPUs", avg[0]));
    let (mut logical, mut ram) = (0, 0);
    for dev in paths("/sys/block").filter(|p| p.join("mm_stat").exists()) {
        let raw = value(dev.join("mm_stat"));
        let mut words = raw.split_whitespace();
        logical += number(words.next().context("zram")?)?;
        ram += number(words.nth(1).context("zram")?)?;
        r.data["zram_logical_bytes"] = json!(logical);
        r.data["zram_ram_bytes"] = json!(ram);
    }
    if r.policy["zram"] == true && !std::fs::read_to_string("/proc/swaps")?.contains("/dev/zram") {
        r.issue(
            Warn,
            "zram",
            "zram inactive",
            "systemctl list-units --type=swap",
        );
    }
    Ok(())
}

pub fn averages(raw: &str, kind: &str) -> Option<[f64; 3]> {
    let line = raw.lines().find(|l| l.starts_with(kind))?;
    let avg = |key: &str| {
        line.split_whitespace()
            .find_map(|s| s.strip_prefix(key))?
            .parse::<f64>()
            .ok()
            .filter(|x| (0.0..=100.0).contains(x))
    };
    Some([avg("avg10=")?, avg("avg60=")?, avg("avg300=")?])
}

pub fn limits(r: &mut Row) -> Result<()> {
    let p = r.policy.clone();
    let raw = value("/proc/self/limits");
    let mut nofile = raw
        .lines()
        .find_map(|l| l.strip_prefix("Max open files"))
        .context("NOFILE")?
        .split_whitespace();
    let soft = number(nofile.next().context("soft")?)?;
    r.data["nofile_soft"] = json!(soft);
    r.data["nofile_soft_below_target"] = json!(soft < p["openFiles"].as_u64().unwrap_or(0));
    for (key, name, n) in [
        (
            "openFiles",
            "nofile_hard",
            number(nofile.next().context("hard")?)?,
        ),
        (
            "inotifyWatches",
            "inotify_max_user_watches",
            number(&value("/proc/sys/fs/inotify/max_user_watches"))?,
        ),
        (
            "inotifyInstances",
            "inotify_max_user_instances",
            number(&value("/proc/sys/fs/inotify/max_user_instances"))?,
        ),
        (
            "namespaces",
            "max_user_namespaces",
            number(&value("/proc/sys/user/max_user_namespaces"))?,
        ),
    ] {
        let min = if key == "namespaces" {
            1
        } else {
            p[key].as_u64().context("policy limits")?
        };
        r.data[name] = json!(n);
        if key == "openFiles" {
            r.fact(format!("NOFILE {soft}/{n}"));
        }
        if n < min {
            r.issue(
                Warn,
                "low",
                format!("{key} {n} < {min}"),
                match key {
                    "openFiles" => "ulimit -Hn",
                    "inotifyWatches" => "sysctl fs.inotify.max_user_watches",
                    "inotifyInstances" => "sysctl fs.inotify.max_user_instances",
                    _ => "sysctl user.max_user_namespaces",
                },
            );
        }
    }
    let raw = value("/proc/self/cgroup");
    let path = raw
        .lines()
        .find_map(|l| l.strip_prefix("0::/"))
        .context("cgroup v2")?;
    ensure!(
        !path.starts_with('/') && !path.contains(".."),
        "non-local cgroup"
    );
    r.data["in_root_cgroup"] = json!(path.is_empty());
    let root = Path::new("/sys/fs/cgroup");
    let leaf = root.join(path);
    let mut limiting = None;
    for dir in leaf.ancestors().take_while(|d| *d != root) {
        let raw = std::fs::read_to_string(dir.join("cgroup.controllers"))
            .context("cgroup controllers")?;
        let controls = raw.split_whitespace().collect::<Vec<_>>();
        if dir == leaf {
            r.data["controllers"] = json!(controls);
        }
        for k in ["pids", "memory", "cpu"] {
            if !controls.contains(&k) {
                continue;
            }
            let cap = value(dir.join(format!("{k}.max")));
            if k == "cpu" {
                let (q, t) = cap.split_once(' ').context("CPU quota")?;
                if q != "max" {
                    let n = number(q)? as f64 / number(t)? as f64;
                    if n < r.data["cpu_quota_cores"].as_f64().unwrap_or(f64::INFINITY) {
                        r.data["cpu_quota_cores"] = json!(n);
                    }
                }
                continue;
            }
            if dir != leaf && cap == "max" {
                continue;
            }
            let current = number(&value(dir.join(format!("{k}.current"))))?;
            if dir == leaf {
                r.data[format!("{k}_current")] = json!(current);
                let event = if k == "memory" { "oom_kill" } else { "max" };
                r.data[format!("{k}_{event}_events")] = json!(number(field(
                    &value(dir.join(format!("{k}.events"))),
                    event
                )?)?);
            }
            if cap == "max" {
                continue;
            }
            let limit = number(&cap)?;
            let free = limit.saturating_sub(current);
            let name = format!("{k}_headroom");
            if free < r.data[&name].as_u64().unwrap_or(u64::MAX) {
                r.data[&name] = json!(free);
                r.data[format!("{k}_cap")] = json!(limit);
                if k == "memory" {
                    limiting = Some((dir, free, limit));
                }
            }
        }
    }
    if r.data["pids_headroom"].as_u64().is_some_and(|x| x < 16) {
        r.issue(
            Warn,
            "tasks",
            "fewer than 16 PIDs available",
            "Check pids.max on this cgroup and its ancestors.",
        );
    }
    if let Some((dir, free, cap)) = limiting {
        r.fact(format!("cgroup headroom {} MiB", free >> 20));
        r.data["limiting_group_oom_kill_events"] = json!(number(field(
            &value(dir.join("memory.events")),
            "oom_kill "
        )?)?);
        let avg = averages(&value(dir.join("memory.pressure")), "full").context("cgroup PSI")?;
        r.data["limiting_group_full"] = json!(avg);
        if free <= (cap / 20).min(512 << 20) && avg[0] >= 1. && avg[1] >= 1. {
            r.issue(
                Warn,
                "memory",
                "near memory limit with sustained pressure",
                "Check memory.events on this cgroup and its ancestors.",
            );
        }
    }
    Ok(())
}

pub fn storage(r: &mut Row) -> Result<()> {
    let p = r.policy.clone();
    let raw = value("/proc/self/mountinfo");
    let mut table = BTreeMap::new();
    for line in raw.lines() {
        let Some((left, right)) = line.split_once(" - ") else {
            continue;
        };
        let a = left.split_whitespace().collect::<Vec<_>>();
        let b = right.split_whitespace().collect::<Vec<_>>();
        let ro = |s: &str| s.split(',').any(|v| v == "ro");
        if a.len() >= 6 && b.len() >= 3 {
            table.insert(a[4], (a[2], b[0], ro(a[5]) || ro(b[2])));
        }
    }
    ensure!(table.contains_key("/"), "mount table");
    let nix = ["/nix/store", "/nix", "/"]
        .iter()
        .find_map(|k| table.get(k))
        .context("missing Nix mount")?
        .0;
    let mut seen = BTreeSet::new();
    let mut targets = BTreeSet::from([
        "/",
        "/boot",
        "/run",
        "/tmp",
        "/home",
        "/var",
        "/nix",
        "/nix/store",
        "/var/lib/nix-build",
    ]);
    targets.extend(
        p["mounts"]
            .as_object()
            .context("mounts")?
            .keys()
            .map(String::as_str),
    );
    let mut volumes = Vec::new();
    for path in targets {
        let expected = p["mounts"][path].as_str();
        let Some(&(dev, kind, ro)) = table.get(path) else {
            if expected.is_some() {
                r.issue(
                    Fail,
                    "missing",
                    format!("missing {path}"),
                    "systemctl --failed --type=mount",
                );
            }
            continue;
        };
        if expected.is_some_and(|k| k != "auto" && k != kind) {
            r.issue(
                Warn,
                "type",
                format!("unexpected filesystem type on {path}"),
                format!("findmnt --mountpoint {path}"),
            );
        }
        if ro
            && path != "/nix/store"
            && (expected.is_some() || matches!(path, "/" | "/nix" | "/var"))
        {
            r.issue(
                Fail,
                "readonly",
                format!("{path} is read-only"),
                format!("findmnt --mountpoint {path}"),
            );
        }
        if !matches!(
            kind,
            "ext2"
                | "ext3"
                | "ext4"
                | "vfat"
                | "btrfs"
                | "xfs"
                | "tmpfs"
                | "f2fs"
                | "zfs"
                | "overlay"
                | "bcachefs"
        ) {
            if expected.is_some() || dev == nix {
                r.gap(format!("no capacity measurement for {path}"));
            }
            continue;
        }
        if !seen.insert(dev) {
            continue;
        }
        let c = CString::new(path)?;
        let mut stats = std::mem::MaybeUninit::uninit();
        // SAFETY: libc initializes statvfs only on success. c lives through the call.
        if unsafe { libc::statvfs(c.as_ptr(), stats.as_mut_ptr()) } != 0 {
            r.gap(format!("statvfs {path}"));
            continue;
        }
        let st = unsafe { stats.assume_init() };
        let total = st.f_blocks.saturating_mul(st.f_frsize);
        let free = st.f_bavail.saturating_mul(st.f_frsize);
        if total == 0 || free > total || st.f_ffree > st.f_files {
            r.gap(format!("capacity {path}"));
            continue;
        }
        let mut min = 0;
        if dev == nix && p.get("host").is_some() {
            min = parse_bytes(&p["minFree"]).context("minFree")?;
            let target = parse_bytes(&p["maxFree"]).context("maxFree")?;
            r.data["nix_min_free_bytes"] = json!(min);
            r.data["nix_target_bytes"] = json!(target);
            r.data["below_nix_target"] = json!(free < target);
        }
        volumes.push(json!({
            "path": path,
            "type": kind,
            "total": total,
            "available": free,
            "inodes": st.f_files,
            "free_inodes": st.f_ffree,
            "read_only": ro,
            "nix": dev == nix
        }));
        space(
            r,
            if dev == nix { "/nix/store" } else { path },
            total,
            free,
            st.f_files,
            st.f_ffree,
            min,
        );
    }
    r.data["filesystems"] = json!(volumes);
    if [
        "generation_count",
        "profile_generation",
        "active_generations",
        "booted_generations",
    ]
    .iter()
    .any(|name| r.wants(name))
    {
        generations(r)?;
    }
    if r.wants("inspect") {
        r.data["inspect"] = json!("du -xh --max-depth=1 /var /home | sort -hr | head");
    }
    if r.wants("system_closure_bytes") {
        match r
            .query("nix", &["path-info", "-S", "/run/current-system"])
            .ok()
            .and_then(|line| line.split_whitespace().last()?.parse::<u64>().ok())
        {
            Some(size) => r.data["system_closure_bytes"] = json!(size),
            None => r.gap("system closure size · nix path-info -Sh /run/current-system"),
        }
    }
    Ok(())
}

fn generations(r: &mut Row) -> Result<()> {
    let root = Path::new("/nix/var/nix/profiles");
    let profile = generation(&root.join("system")).context("system profile generation")?;
    let active = std::fs::canonicalize("/run/current-system")?;
    let boot = std::fs::canonicalize("/run/booted-system")?;
    let mut count = 0;
    let mut running = BTreeSet::new();
    let mut booted = BTreeSet::new();
    for file in std::fs::read_dir(root)? {
        let file = file?;
        let Some(n) = file.file_name().to_str().and_then(generation_number) else {
            continue;
        };
        count += 1;
        let Ok(path) = file.path().canonicalize() else {
            r.gap("unreadable generation · nixos-rebuild list-generations");
            continue;
        };
        if path == active {
            running.insert(n);
        }
        if path == boot {
            booted.insert(n);
        }
    }
    r.data["generation_count"] = json!(count);
    r.data["profile_generation"] = json!(profile);
    r.data["active_generations"] = json!(running);
    r.data["booted_generations"] = json!(booted);
    r.fact(format!("{count} generations · profile {profile}"));
    Ok(())
}
