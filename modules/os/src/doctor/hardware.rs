use super::{Row, probes::*};
use crate::Status::{Fail, Warn};
use anyhow::Result;
use serde_json::json;

pub fn disks(r: &mut Row) -> Result<()> {
    r.data["release"] = json!(value("/proc/sys/kernel/osrelease"));
    let bits = r.data["taint_bits"].as_u64().unwrap_or(0);
    let labels = [
        "proprietary_module",
        "forced_module",
        "unsupported_cpu",
        "forced_unload",
        "machine_check",
        "bad_page",
        "userspace",
        "oops",
        "acpi_override",
        "kernel_warning",
        "staging_driver",
        "firmware_workaround",
        "out_of_tree_module",
        "unsigned_module",
        "soft_lockup",
        "live_patch",
        "auxiliary",
        "randstruct",
        "in_kernel_test",
        "fwctl",
    ];
    r.data["taints"] = json!(
        labels
            .iter()
            .enumerate()
            .filter(|(i, _)| bits & (1 << i) != 0)
            .map(|(_, s)| s)
            .collect::<Vec<_>>()
    );
    let mut errors = 0u64;
    for p in paths("/sys/fs/ext4").filter(|p| p.join("errors_count").exists()) {
        errors += number(&value(p.join("errors_count")))?;
        r.data["ext4_errors_recorded"] = json!(errors);
    }
    if errors > 0 {
        r.issue(
            Warn,
            "ext4",
            format!("{errors} historical ext4 errors"),
            "grep . /sys/fs/ext4/*/last_error_time",
        );
    }
    let mut states = Vec::new();
    for p in paths("/sys/class/nvme") {
        let state = value(p.join("state"));
        if !safe(&state) {
            r.gap("NVMe state");
            continue;
        }
        if state != "live" {
            r.issue(
                Warn,
                "nvme",
                "NVMe controller not live",
                "grep . /sys/class/nvme/*/state",
            );
        }
        states.push(state);
    }
    r.data["nvme_controllers"] = json!(states);
    Ok(())
}

fn degrees(s: &str) -> Option<f64> {
    s.parse::<u32>()
        .ok()
        .filter(|n| (1..=150000).contains(n))
        .map(|n| n as f64 / 1000.)
}

fn temperature(r: &mut Row, name: &str, t: f64, limit: Option<f64>) {
    if name != "Tctl" || r.data["sensor"] != "Tdie" {
        r.data["sensor"] = json!(name);
        r.data["cpu_celsius"] = json!(t);
        if let Some(data) = r.data.as_object_mut() {
            data.remove("threshold_celsius");
        }
        if let Some(n) = limit {
            r.data["threshold_celsius"] = json!(n);
        }
    }
    if limit.is_some_and(|n| t >= n) {
        r.issue(
            Warn,
            "temperature",
            format!("{name} at {t} °C"),
            "grep . /sys/class/hwmon/hwmon*/temp*_input /sys/class/thermal/thermal_zone*/temp",
        );
    }
}

pub fn power(r: &mut Row) -> Result<()> {
    let p = r.policy.clone();
    let pi = p["deviceTree"]
        .as_str()
        .is_some_and(|s| s.contains("rpi-5"));
    // Do not wake GPUs or poll NVMe SMART for a CPU temperature.
    for dir in paths("/sys/class/hwmon") {
        match value(dir.join("name")).as_str() {
            "k10temp" | "coretemp" => {
                for path in paths(&dir) {
                    let Some(prefix) = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .and_then(|s| s.strip_suffix("_label"))
                    else {
                        continue;
                    };
                    let label = value(&path);
                    if matches!(label.as_str(), "Tctl" | "Tdie" | "Package id 0")
                        && let Some(t) = degrees(&value(dir.join(format!("{prefix}_input"))))
                    {
                        temperature(
                            r,
                            &label,
                            t,
                            degrees(&value(dir.join(format!("{prefix}_crit")))),
                        );
                    }
                }
            }
            "rpi_volt" => {
                let low = number(&value(dir.join("in0_lcrit_alarm")))? != 0;
                r.data["recent_undervoltage"] = json!(low);
                if low {
                    r.issue(
                        Warn,
                        "voltage",
                        "recent undervoltage",
                        "Check the Raspberry Pi power supply.",
                    );
                }
            }
            _ => (),
        }
    }
    if pi && r.data["recent_undervoltage"].is_null() {
        r.gap("undervoltage sensor");
    }
    if r.data["cpu_celsius"].is_null() {
        for d in paths("/sys/class/thermal") {
            let name = value(d.join("type"));
            if matches!(
                name.as_str(),
                "cpu-thermal" | "cpu_thermal" | "x86_pkg_temp"
            ) && let Some(t) = degrees(&value(d.join("temp")))
            {
                temperature(r, &name, t, pi.then_some(80.));
                break;
            }
        }
    }
    if let Some(t) = r.data["cpu_celsius"].as_f64() {
        r.fact(format!("CPU {t:.1} °C"));
    } else {
        r.gap("CPU temperature");
    }
    let batteries = paths("/sys/class/power_supply")
        .filter(|d| {
            value(d.join("type")) == "Battery"
                && value(d.join("scope")) != "Device"
                && value(d.join("present")) != "0"
        })
        .collect::<Vec<_>>();
    r.data["system_batteries"] = json!(batteries.len());
    let b = &p["battery"];
    if batteries.is_empty() && b["low"].is_number() {
        r.gap("configured battery missing");
    }
    if b["action"].is_number() {
        r.data["battery_action_percent"] = b["action"].clone();
    }
    for d in &batteries {
        let state = value(d.join("status"));
        let n = number(&value(d.join("capacity")))?;
        if n > 100
            || !matches!(
                state.as_str(),
                "Charging" | "Discharging" | "Full" | "Not charging"
            )
        {
            r.gap("battery state");
            continue;
        }
        r.fact(format!("{state} {n}%"));
        let discharging = state == "Discharging";
        if batteries.len() == 1 {
            r.data["battery_status"] = json!(state);
            r.data["battery_percent"] = json!(n);
            r.data["discharging"] = json!(discharging);
        }
        if discharging && n <= b["low"].as_u64().unwrap_or(20) {
            r.issue(
                if n <= b["critical"].as_u64().unwrap_or(10) {
                    Fail
                } else {
                    Warn
                },
                "battery",
                format!("battery at {n}%"),
                "Check external power.",
            );
        }
    }
    Ok(())
}
