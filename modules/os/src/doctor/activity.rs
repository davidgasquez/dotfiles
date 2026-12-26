use super::{Row, probes::*};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    collections::BTreeMap,
    path::PathBuf,
    time::{Duration, Instant},
};

type Counters = BTreeMap<PathBuf, [u64; 2]>;

struct Sample {
    at: Instant,
    cpu: [u64; 2],
    disks: Counters,
    links: Counters,
    services: BTreeMap<String, [u64; 3]>,
}

fn sample(p: &serde_json::Value) -> Result<Sample> {
    let at = Instant::now();
    let ticks = value("/proc/stat")
        .split_whitespace()
        .skip(1)
        .take(8)
        .map(number)
        .collect::<Result<Vec<_>>>()?;
    ensure!(ticks.len() == 8, "CPU counter");
    let total: u64 = ticks.iter().sum();
    let mut disks = Counters::new();
    let mut links = Counters::new();
    for path in paths("/sys/block").filter(|p| p.join("device").exists()) {
        let raw = value(path.join("stat"));
        let mut words = raw.split_whitespace();
        disks.insert(
            path,
            [
                number(words.nth(2).context("reads")?)? * 512,
                number(words.nth(3).context("writes")?)? * 512,
            ],
        );
    }
    for path in paths("/sys/class/net").filter(|p| p.join("device").exists()) {
        let stats = path.join("statistics");
        links.insert(
            path,
            [
                number(&value(stats.join("rx_bytes")))?,
                number(&value(stats.join("tx_bytes")))?,
            ],
        );
    }
    let mut services = BTreeMap::new();
    let mut collect = |scope: &str, root: &str, keys: &[&str], extra: &[&str]| {
        for unit in keys
            .iter()
            .flat_map(|k| {
                p[k].as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str())
            })
            .chain(extra.iter().copied())
            .filter(|u| u.ends_with(".service"))
        {
            let dir = PathBuf::from(root).join(unit);
            let parse = || -> Result<_> {
                Ok([
                    number(field(&value(dir.join("cpu.stat")), "usage_usec ")?)?,
                    number(&value(dir.join("memory.current")))?,
                    number(field(&value(dir.join("memory.stat")), "anon ")?)?,
                ])
            };
            if let Ok(data) = parse() {
                services.insert(format!("{scope}:{unit}"), data);
            }
        }
    };
    collect(
        "system",
        "/sys/fs/cgroup/system.slice",
        &["system"],
        &[
            "nix-daemon.service",
            "nixos-upgrade.service",
            "systemd-journald.service",
        ],
    );
    if owner() {
        let id = unsafe { libc::getuid() };
        for slice in ["app.slice", "session.slice"] {
            collect(
                "user",
                &format!("/sys/fs/cgroup/user.slice/user-{id}.slice/user@{id}.service/{slice}"),
                &["session", "graphical"],
                &["t3code.service", "pi-roam.service", "pipewire.service"],
            );
        }
    }
    Ok(Sample {
        at,
        cpu: [total - ticks[3] - ticks[4], total],
        disks,
        links,
        services,
    })
}

fn rates(a: &Counters, b: &Counters, secs: f64) -> Option<[u64; 2]> {
    if a.is_empty() || a.len() != b.len() {
        return None;
    }
    let mut delta = [0, 0];
    for (k, v) in a {
        for i in 0..2 {
            delta[i] += b.get(k)?[i].checked_sub(v[i])?;
        }
    }
    Some(delta.map(|n| (n as f64 / secs) as u64))
}

pub fn activity(r: &mut Row) -> Result<()> {
    let a = sample(&r.policy)?;
    std::thread::sleep(Duration::from_millis(500));
    let b = sample(&r.policy)?;
    let dt = b.at - a.at;
    let secs = dt.as_secs_f64();
    r.data["sample_ms"] = json!(dt.as_millis());
    if let [Some(busy), Some(total)] = [
        b.cpu[0].checked_sub(a.cpu[0]),
        b.cpu[1].checked_sub(a.cpu[1]),
    ] && total > 0
        && busy <= total
    {
        let pct = busy as f64 * 100. / total as f64;
        r.data["cpu_busy_percent"] = json!(pct);
        r.fact(format!("CPU {pct:.1}%"));
    } else {
        r.gap("CPU delta");
    }
    for (name, old, new, keys) in [
        ("disk", &a.disks, &b.disks, ["disk_read", "disk_write"]),
        ("network", &a.links, &b.links, ["network_rx", "network_tx"]),
    ] {
        if let Some(pair) = rates(old, new, secs) {
            r.fact(format!("{name} {}/{} KiB/s", pair[0] >> 10, pair[1] >> 10));
            for i in 0..2 {
                r.data[format!("{}_bytes_per_second", keys[i])] = json!(pair[i]);
            }
        } else {
            r.gap(format!("{name} delta"));
        }
    }
    let mut units = Vec::new();
    for (unit, [us, memory, anon]) in b.services {
        if let Some(delta) = a
            .services
            .get(&unit)
            .and_then(|prev| us.checked_sub(prev[0]))
        {
            units.push((
                delta,
                json!({
                    "unit": unit,
                    "cpu": delta as f64 / (secs * 1e6),
                    "memory": memory,
                    "anonymous": anon
                }),
            ));
        }
    }
    units.sort_by_key(|u| std::cmp::Reverse(u.0));
    r.data["sampled_services"] = json!(units.into_iter().map(|(_, u)| u).collect::<Vec<_>>());
    Ok(())
}
