use super::{Row, capacity, hardware, history};
use crate::Status::{Fail, Warn};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const GIB: u64 = 1 << 30;

fn read(path: &str) -> Result<String> {
    fs::read_to_string(path).with_context(|| format!("check access to {path}"))
}

pub(super) fn number(s: &str) -> Result<u64> {
    s.trim().parse().context("numeric value unavailable")
}

pub(super) fn generic() -> Value {
    json!({
        "system": [],
        "session": [],
        "graphical": [],
        "systemTimers": [],
        "userTimers": [],
        "mounts": {},
        "openFiles": 0,
        "inotifyWatches": 0,
        "inotifyInstances": 0
    })
}

pub(super) fn load_policy(path: &str) -> Option<Value> {
    use std::os::unix::fs::OpenOptionsExt;
    if path == "none" {
        return Some(generic());
    }
    let mut bytes = Vec::new();
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    file.take(65537).read_to_end(&mut bytes).ok()?;
    if bytes.len() > 65536 {
        return None;
    }
    let p: Value = serde_json::from_slice(&bytes).ok()?;
    let host = read("/proc/sys/kernel/hostname").ok()?;
    if p["version"] != 1
        || p["host"] != host.trim()
        || p["user"] != "david"
        || p["mounts"]["/"].as_str()?.is_empty()
    {
        return None;
    }
    for key in [
        "system",
        "session",
        "graphical",
        "systemTimers",
        "userTimers",
    ] {
        for u in p[key].as_array()? {
            let name = u.as_str()?;
            if !safe(name)
                || name.starts_with('-')
                || !name.contains('.')
                || (key.ends_with("Timers") && !name.ends_with(".timer"))
            {
                return None;
            }
        }
    }
    for path in p["mounts"].as_object()?.keys() {
        if !safe(p["mounts"][path].as_str()?)
            || !path.starts_with('/')
            || path.contains("..")
            || !path
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/_-.".contains(&b))
        {
            return None;
        }
    }
    if let Some(dt) = p["deviceTree"].as_str()
        && (dt.starts_with('/') || dt.contains("..") || !dt.ends_with(".dtb"))
    {
        return None;
    }
    if p["system"].as_array()?.is_empty()
        || p["lockSha256"].as_str()?.len() != 64
        || !p["lockSha256"]
            .as_str()?
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
        || parse_bytes(&p["minFree"])? == 0
        || !p["inputTimes"].as_object()?.keys().all(|k| safe(k))
        || parse_bytes(&p["minFree"])? > parse_bytes(&p["maxFree"])?
    {
        return None;
    }
    Some(p)
}

pub(super) fn safe(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".:_-".contains(&b))
}

pub(crate) fn owner() -> bool {
    let uid = unsafe { libc::getuid() };
    read("/etc/passwd").is_ok_and(|s| {
        s.lines().any(|l| {
            l.starts_with("david:") && l.split(':').nth(2).and_then(|v| v.parse().ok()) == Some(uid)
        })
    })
}

impl Row {
    pub(super) fn query(&self, tool: &str, args: &[&str]) -> Result<String> {
        let Some(deadline) = self.context.deadline else {
            return query(tool, args);
        };
        let remaining = deadline.saturating_duration_since(Instant::now());
        ensure!(!remaining.is_zero(), "{tool} timed out");
        query_for(tool, args, remaining)
    }
}

// Upgrade verification runs outside a doctor report.
pub(crate) fn query(tool: &str, args: &[&str]) -> Result<String> {
    query_for(tool, args, Duration::from_secs(3))
}

fn query_for(tool: &str, args: &[&str], timeout: Duration) -> Result<String> {
    let mut child =
        Command::new(option_env!("OS_TIMEOUT").unwrap_or("/run/current-system/sw/bin/timeout"))
            .args(["-k", "0.1s"])
            .arg(format!("{:.9}s", timeout.as_secs_f64()))
            .arg(format!("/run/current-system/sw/bin/{tool}"))
            .args(args)
            .current_dir("/")
            .env_clear()
            .env("LC_ALL", "C")
            .env("SYSTEMD_COLORS", "0")
            .env(
                "XDG_RUNTIME_DIR",
                format!("/run/user/{}", unsafe { libc::getuid() }),
            )
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("failed to start {tool}"))?;
    let mut data = Vec::new();
    let read = child
        .stdout
        .take()
        .context("stdout")?
        .take(4194305)
        .read_to_end(&mut data);
    let status = child.wait()?;
    ensure!(read? <= 4194304, "excessive output from {tool}");
    ensure!(status.code() != Some(124), "{tool} timed out");
    if tool == "curl" && status.code() == Some(7) {
        anyhow::bail!("connection_failed")
    }
    ensure!(
        status.success(),
        "{tool} failed · check permissions and session"
    );
    String::from_utf8(data).context("invalid UTF-8 response")
}

pub(super) fn value(path: impl AsRef<Path>) -> String {
    fs::read_to_string(path)
        .unwrap_or_default()
        .trim()
        .to_owned()
}

pub(super) fn paths(root: impl AsRef<Path>) -> impl Iterator<Item = std::path::PathBuf> {
    fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
}

pub(super) fn field<'a>(s: &'a str, name: &str) -> Result<&'a str> {
    s.lines()
        .find_map(|l| l.strip_prefix(name))
        .and_then(|v| v.split_whitespace().next())
        .with_context(|| format!("missing {name}"))
}

pub fn resources(r: &mut Row) -> Result<()> {
    let mem = read("/proc/meminfo")?;
    let kib = |k| {
        number(field(&mem, k)?)?
            .checked_mul(1024)
            .context("size out of range")
    };
    let (total, available) = (kib("MemTotal:")?, kib("MemAvailable:")?);
    ensure!(total > 0 && available <= total, "inconsistent MemAvailable");
    memory(r, total, available);
    let swap_total = kib("SwapTotal:")?;
    let used = swap_total
        .checked_sub(kib("SwapFree:")?)
        .context("inconsistent swap")?;
    r.fact(format!("swap used {} MiB", used >> 20));
    r.data["swap_bytes"] = json!(swap_total);
    r.data["swap_used_bytes"] = json!(used);
    capacity::load(r)
}

fn memory(r: &mut Row, total: u64, free: u64) {
    r.data["memory_bytes"] = json!(total);
    r.data["memory_available_bytes"] = json!(free);
    let detail = format!("RAM available {} of {} MiB", free >> 20, total >> 20);
    r.fact(&detail);
    let ratio = free as f64 / total as f64;
    if free < 2 * GIB && ratio < 0.10 {
        let level = if free < GIB / 2 && ratio < 0.03 {
            Fail
        } else {
            Warn
        };
        r.issue(level, "low", detail, "free -h");
    }
}

pub fn pressure(r: &mut Row) -> Result<()> {
    for name in ["cpu", "memory", "io"] {
        let raw = value(format!("/proc/pressure/{name}"));
        let kinds: &[&str] = if name == "cpu" {
            &["some"]
        } else {
            &["some", "full"]
        };
        for kind in kinds {
            let key = format!("{name}_{kind}");
            if let Some(avg) = capacity::averages(&raw, kind) {
                r.data[&key] = json!(avg);
                if *kind == "full" {
                    psi(
                        r,
                        name,
                        avg[0],
                        avg[1],
                        if name == "memory" { 1.0 } else { 5.0 },
                    );
                }
            } else {
                r.gap(format!("PSI {key}"));
            }
        }
    }
    Ok(())
}

fn psi(r: &mut Row, name: &str, a: f64, b: f64, threshold: f64) {
    let fact = format!("{name} full 10/60s {a:.2}/{b:.2}%");
    r.fact(&fact);
    if a >= threshold && b >= threshold {
        r.issue(Warn, "sustained", fact, "vmstat 1 3");
    }
}

pub(super) fn parse_bytes(v: &Value) -> Option<u64> {
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    let s = v.as_str()?;
    let (n, suffix) = s.split_at(s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len()));
    let shift = match suffix {
        "" => 0,
        "K" => 10,
        "M" => 20,
        "G" => 30,
        "T" => 40,
        _ => return None,
    };
    n.parse::<u64>().ok()?.checked_mul(1 << shift)
}

pub(super) fn space(
    r: &mut Row,
    path: &str,
    total: u64,
    free: u64,
    inodes: u64,
    left: u64,
    min: u64,
) {
    let threshold = (total / 10).min(10 * GIB).max(min);
    let fact = format!(
        "{path} {} MiB free, warn < {} MiB",
        free >> 20,
        threshold >> 20
    );
    if path == "/nix/store" {
        r.fact(&fact);
    }
    if free < threshold.max(1) {
        let level = if free < (total / 50).clamp(1, GIB) {
            Fail
        } else {
            Warn
        };
        r.issue(level, "space", fact, format!("df -h -- {path}"));
    }
    if inodes > 0 {
        let pct = 100. * left as f64 / inodes as f64;
        if path == "/nix/store" {
            r.fact(format!("free inodes {pct:.1}%"));
        }
        if pct < 5. {
            r.issue(
                if pct < 1. { Fail } else { Warn },
                "inodes",
                format!("{path} · {pct:.1}% inodes remaining"),
                format!("df -i -- {path}"),
            );
        }
    }
}

pub fn kernel(r: &mut Row) -> Result<()> {
    let oom = number(field(&read("/proc/vmstat")?, "oom_kill ")?)?;
    r.fact(format!("OOM kills since boot {oom}"));
    if oom > 0 {
        r.issue(
            Warn,
            "oom",
            format!("{oom} processes killed by OOM"),
            "journalctl -k -b -g 'oom|out of memory|killed process'",
        );
    }
    let bits = number(&read("/proc/sys/kernel/tainted")?)?;
    r.fact(format!("taint 0x{bits:x}"));
    if bits & ((1 << 4) | (1 << 5) | (1 << 7) | (1 << 14)) != 0 {
        r.issue(
            Warn,
            "taint",
            "kernel error taint flags set",
            "journalctl -k -b -p err",
        );
    }
    r.data["oom_kills_since_boot"] = json!(oom);
    r.data["taint_bits"] = json!(bits);
    hardware::disks(r)
}

pub fn network(r: &mut Row) -> Result<()> {
    let links: Vec<Value> = serde_json::from_str(&r.query("ip", &["-j", "link", "show", "up"])?)?;
    let up: Vec<_> = links.iter().filter(|l| l["ifname"] != "lo").collect();
    let running: Vec<_> = up
        .iter()
        .filter(|l| {
            l["flags"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v == "LOWER_UP"))
        })
        .map(|l| &l["ifname"])
        .collect();
    r.data["non_loopback_up"] = json!(up.len());
    r.data["running"] = json!(running.len());
    let mut total = 0;
    for family in ["-4", "-6"] {
        let routes = r.query(
            "ip",
            &[family, "-j", "route", "show", "table", "all", "default"],
        )?;
        let records: Vec<Value> = serde_json::from_str(&routes)?;
        let n = records
            .iter()
            .filter(|route| {
                route["dst"] == "default"
                    && route.get("dev").is_some()
                    && running.contains(&&route["dev"])
                    && route.get("type").is_none_or(|t| t == "unicast")
                    && !route["flags"]
                        .as_array()
                        .is_some_and(|v| v.iter().any(|f| f == "linkdown" || f == "dead"))
            })
            .count();
        r.fact(format!("IPv{} default routes {n}", &family[1..]));
        r.data[format!("ipv{}_defaults", &family[1..])] = json!(n);
        total += n;
    }
    if total == 0 {
        r.issue(
            Warn,
            "default",
            "no default routes on running interfaces",
            "ip route show table all default",
        );
    }
    if r.policy["system"]
        .as_array()
        .is_some_and(|v| v.iter().any(|u| u == "tailscaled.service"))
    {
        super::agents::tailscale(r)?;
    }
    Ok(())
}

pub fn clock(r: &mut Row) -> Result<()> {
    // SAFETY: Linux timex is plain integer storage. modes=0 queries only.
    let mut tx: libc::timex = unsafe { std::mem::zeroed() };
    let state = unsafe { libc::adjtimex(&mut tx) };
    ensure!(state >= 0, "adjtimex unavailable");
    r.data["synchronized"] = json!(state != libc::TIME_ERROR);
    r.data["max_error_us"] = json!(tx.maxerror);
    r.fact(format!("max error {} µs", tx.maxerror));
    if state == libc::TIME_ERROR {
        let uptime = read("/proc/uptime")?
            .split_whitespace()
            .next()
            .context("uptime")?
            .parse::<f64>()?;
        if uptime >= 300. {
            r.issue(
                Warn,
                "unsynced",
                "clock unsynchronized",
                "systemctl status systemd-timesyncd.service",
            );
        } else {
            r.data["boot_grace"] = json!(true);
            r.fact("within 300s boot grace");
        }
    } else {
        r.fact("synchronized");
    }
    Ok(())
}

pub(crate) fn generation(path: &Path) -> Option<u64> {
    let link = fs::read_link(path).ok()?;
    generation_number(link.file_name()?.to_str()?)
}

pub(super) fn generation_number(name: &str) -> Option<u64> {
    name.strip_prefix("system-")?
        .strip_suffix("-link")?
        .parse()
        .ok()
}

pub(crate) fn boot_files(
    boot: &Path,
    profile: &Path,
) -> impl Iterator<Item = (&'static str, std::io::Result<bool>)> {
    ["kernel", "kernel-modules", "initrd"]
        .into_iter()
        .map(move |file| {
            let changed = profile
                .join(file)
                .canonicalize()
                .and_then(|b| boot.join(file).canonicalize().map(|a| a != b));
            (file, changed)
        })
}

pub fn deployment(r: &mut Row) -> Result<()> {
    let boot = fs::canonicalize("/run/booted-system").context("check /run/booted-system")?;
    let active = fs::canonicalize("/run/current-system").context("check /run/current-system")?;
    let profile =
        fs::canonicalize("/nix/var/nix/profiles/system").context("check system profile")?;
    r.data["active_is_booted"] = json!(active == boot);
    r.data["profile_is_active"] = json!(profile == active);
    let version = value(active.join("nixos-version"));
    if !version.is_empty() {
        r.data["nixos_version"] = json!(version);
    } else {
        r.gap("system version");
    }
    if let Some(n) = generation(Path::new("/nix/var/nix/profiles/system")) {
        r.data["profile_generation"] = json!(n);
        r.fact(format!("generation {n}"));
    }
    r.fact(if profile == active {
        "profile active"
    } else {
        "profile differs from active system"
    });
    if boot != active {
        r.fact("switched since boot");
    }
    let mut changed = Vec::new();
    let mut complete = true;
    for (file, result) in boot_files(&boot, &profile) {
        complete &= result.is_ok();
        match result {
            Err(_) if matches!(profile.join(file).try_exists(), Ok(false)) => r.issue(
                Fail,
                "missing",
                format!("missing {file} in profile"),
                format!("ls -l /nix/var/nix/profiles/system/{file}"),
            ),
            Ok(true) => changed.push(file),
            Ok(false) => (),
            Err(_) => r.gap(format!("could not compare {file}")),
        }
    }
    r.data["changed_boot_files"] = json!(changed);
    if complete && changed.is_empty() {
        r.fact("boot files unchanged");
    }
    if let Some(tree) = r.policy["deviceTree"].as_str() {
        if active != profile {
            r.gap("profile has unknown DTB policy");
        } else if profile
            .join("dtbs")
            .join(tree)
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
        {
            r.data["device_tree_present"] = json!(true);
        } else {
            r.issue(
                Fail,
                "dtb",
                "device tree missing",
                "ls -R /nix/var/nix/profiles/system/dtbs",
            );
        }
    }
    if !changed.is_empty() {
        r.issue(
            Warn,
            "boot",
            format!("reboot to load {}", changed.join(", ")),
            "ls -l /run/booted-system/{kernel,kernel-modules,initrd} /nix/var/nix/profiles/system/{kernel,kernel-modules,initrd}",
        );
    }
    Ok(())
}

pub fn boot(r: &mut Row) -> Result<()> {
    let time = r.query("systemd-analyze", &["time"])?;
    let startup = time.lines().next().context("systemd-analyze time")?;
    r.data["startup"] = json!(startup);
    r.fact(startup.trim().trim_start_matches("Startup finished in "));
    let blame = r.query("systemd-analyze", &["blame", "--no-pager"])?;
    let slow: Vec<_> = blame
        .lines()
        .filter_map(|line| {
            let (duration, name) = line.trim().rsplit_once(' ')?;
            (name.ends_with(".service") && super::label(name) == name)
                .then(|| format!("{name} {duration}"))
        })
        .take(3)
        .collect();
    if let Some(first) = slow.first() {
        r.fact(format!("longest service {first}"));
    }
    r.data["slow_services"] = json!(slow);
    r.data["inspect"] = json!("systemd-analyze critical-chain");
    r.fact("→ systemd-analyze critical-chain");
    Ok(())
}

pub fn upgrade(r: &mut Row) -> Result<()> {
    history::status(r);
    if r.policy["upgrade"] == true
        && let Err(e) = history::check(r)
    {
        r.gap(format!("{e} · journalctl -u nixos-upgrade.service -n 50"));
    }
    let p = r.policy.clone();
    if p["lockSha256"].is_string() {
        r.data["lock_sha256"] = p["lockSha256"].clone();
        history::freshness(r, &p["inputTimes"])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Action, Cli, Outcome};
    use clap::Parser;

    fn report(args: &str, free: u64, disk: u64, gap: bool) -> (u8, String) {
        let cli = Cli::parse_from(["os", "doctor"].into_iter().chain(args.split_whitespace()));
        let Some(Action::Doctor(opts)) = cli.cmd else {
            unreachable!()
        };
        let outcome = super::super::run_with(opts, cli.json, true, |checks, _| {
            checks
                .iter()
                .map(|check| {
                    let mut row = Row::default();
                    match check.id {
                        "resources" => memory(&mut row, 16 * GIB, free),
                        "storage" => space(
                            &mut row,
                            "/nix/store",
                            100 * GIB,
                            disk,
                            10000,
                            9200,
                            2 * GIB,
                        ),
                        "pressure" if gap => row.gap("private /proc/pressure/io"),
                        _ => {}
                    }
                    row
                })
                .collect()
        });
        let Outcome::Stdout(status, text) = outcome else {
            panic!("expected report")
        };
        (status.code(), text)
    }

    #[test]
    fn coverage_and_health_are_independent() {
        for (free, disk, gap, expected) in [
            (6 * GIB, 50 * GIB, false, 0),
            (6 * GIB, 4 * GIB, false, 1),
            (GIB / 4, 50 * GIB, false, 2),
            (6 * GIB, 50 * GIB, true, 3),
            (GIB / 4, 50 * GIB, true, 2),
            (6 * GIB, 4 * GIB, true, 1),
        ] {
            let (code, text) = report("", free, disk, gap);
            assert_eq!(code, expected);
            assert!(!text.contains("os doctor"));
            if disk == 4 * GIB {
                assert!(text.contains("-> df -h -- /nix/store"));
            }
            if free < GIB {
                assert!(text.contains("-> free -h"));
            }
            let doc: Value = serde_json::from_str(&report("--json", free, disk, gap).1).unwrap();
            assert_eq!(doc["exit_code"], code);
            assert_eq!(doc["coverage"]["complete"], if gap { 14 } else { 15 });
            assert!(doc.get("duration_ms").is_none());
        }
    }

    #[test]
    fn share_redacts_facts_paths_timing_and_advice() {
        for args in ["share capacity", "share capacity --json"] {
            let (code, text) = report(args, GIB / 4, 50 * GIB, true);
            assert_eq!(code, 2);
            assert!(text.contains("resources.low") && text.contains("pressure"));
            for private in [
                "256",
                "MiB",
                "/proc",
                "/nix",
                "duration_ms",
                "detail",
                "next",
                "facts",
                "->",
            ] {
                assert!(!text.contains(private), "{text}");
            }
            if args.ends_with("--json") {
                let doc: Value = serde_json::from_str(&text).unwrap();
                assert_eq!(doc["checks"][1]["has_gaps"], true);
                assert!(doc["checks"][0].get("data").is_none());
            }
        }
    }

    #[test]
    fn field_selection_does_not_hide_findings() {
        let args = "resources --fields memory_bytes";
        let (code, text) = report(args, GIB / 4, 50 * GIB, false);
        assert_eq!(code, 2);
        assert!(text.contains("memory_bytes = 17179869184") && text.contains("resources.low"));
        let doc: Value =
            serde_json::from_str(&report(&format!("{args} --json"), GIB / 4, 50 * GIB, false).1)
                .unwrap();
        let check = &doc["checks"][0];
        assert_eq!(check["data"], json!({"memory_bytes":17179869184u64}));
        assert_eq!(check["issues"][0]["id"], "resources.low");
        assert!(check.get("facts").is_none());
    }
}
