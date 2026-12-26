use super::{Row, probes::*};
use crate::Status::{Fail, Warn};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

type Props<'a> = BTreeMap<&'a str, &'a str>;

fn get<'a>(p: &Props<'a>, key: &str) -> &'a str {
    p.get(key).copied().unwrap_or("")
}

fn stamp(s: &str) -> Option<u64> {
    s.trim_start_matches('@')
        .parse()
        .ok()
        .filter(|n| (1..=253402300799).contains(n))
}

fn skipped(p: &Props) -> bool {
    get(p, "Result") == "exec-condition"
        || (!get(p, "ConditionTimestamp").is_empty() && get(p, "ConditionResult") == "no")
}

fn exit(p: &Props) -> Option<u8> {
    stamp(get(p, "ExecMainExitTimestamp"))?;
    if get(p, "ExecMainCode") != "1" {
        return None;
    }
    get(p, "ExecMainStatus").parse().ok()
}

fn outcome(timer: &Props, job: &Props) -> &'static str {
    let Some(trigger) = stamp(get(timer, "LastTriggerUSec")) else {
        return "no_trigger_recorded";
    };
    if get(job, "LoadState") != "loaded" {
        return "unverified";
    }
    let active = get(job, "ActiveState");
    if active == "activating" || (active == "active" && get(job, "SubState") == "running") {
        return "running";
    }
    if skipped(job) && stamp(get(job, "ConditionTimestamp")).is_some_and(|t| t >= trigger) {
        return "skipped";
    }
    if active == "failed" {
        return "failed";
    }
    if stamp(get(job, "ExecMainExitTimestamp")).is_none_or(|t| t < trigger) || skipped(job) {
        return "unverified";
    }
    match get(job, "Result") {
        "success" => match exit(job) {
            None => "unverified",
            Some(n)
                if n != 0
                    && !get(job, "SuccessExitStatus")
                        .split_whitespace()
                        .any(|s| s == get(job, "ExecMainStatus")) =>
            {
                "nonzero_exit"
            }
            _ => "completed",
        },
        "" => "unverified",
        _ => "failed",
    }
}

pub fn label(name: &str) -> &str {
    if safe(name)
        && !name.starts_with('-')
        && !name.starts_with("app-")
        && !name.starts_with("run-")
        && [".service", ".timer", ".target", ".socket", ".slice"]
            .iter()
            .any(|s| name.ends_with(s))
    {
        name
    } else {
        "other-unit"
    }
}

fn roam(r: &mut Row) -> Result<()> {
    let text = match r.query(
        "curl",
        &[
            "-q",
            "--silent",
            "--noproxy",
            "*",
            "--max-time",
            "1",
            "--max-filesize",
            "131072",
            "--write-out",
            "\n%{http_code}",
            "http://127.0.0.1:8799/",
        ],
    ) {
        Ok(v) => v,
        Err(e) if e.to_string() == "connection_failed" => {
            r.issue(
                Warn,
                "roam",
                "Pi Roam not accepting connections",
                "systemctl --user status pi-roam.service",
            );
            return Ok(());
        }
        Err(e) => return Err(e),
    };
    let (page, code) = text.rsplit_once('\n').context("local Pi Roam response")?;
    let code = number(code)?;
    r.data["roam_http"] = json!(code);
    if code != 200 {
        r.issue(
            Warn,
            "roam",
            format!("Pi Roam HTTP {code}"),
            "systemctl --user status pi-roam.service",
        );
    } else if !page.contains("<title>Pi Roam</title>") {
        r.gap("unrecognized Pi Roam page");
    } else {
        r.fact("Pi Roam HTTP 200");
    }
    Ok(())
}

pub fn system(r: &mut Row) -> Result<()> {
    manager(r, false)
}

pub fn user(r: &mut Row) -> Result<()> {
    manager(r, true)
}

fn manager(r: &mut Row, user: bool) -> Result<()> {
    let (scope, key, timers, next) = if user {
        (
            "--user",
            "session",
            "userTimers",
            "systemctl --user --failed",
        )
    } else {
        ("--system", "system", "systemTimers", "systemctl --failed")
    };
    let status = |name: &str| format!("systemctl {scope} status -- {name}");
    let text = r.query(
        "systemctl",
        &[
            scope,
            "--no-pager",
            "show",
            "-p",
            "SystemState,NFailedUnits,NJobs",
        ],
    )?;
    let state = field(&text, "SystemState=")?;
    let failed = number(field(&text, "NFailedUnits=")?)?;
    r.data["manager_state"] = json!(state);
    r.data["failed_units"] = json!(failed);
    r.data["jobs"] = json!(number(field(&text, "NJobs=")?)?);
    r.fact(format!("{state} · {failed} failed units"));
    if state != "running" && state != "degraded" {
        r.issue(Warn, "manager", state, next);
    }
    let mut seen = BTreeSet::new();
    let mut observed = 0;
    let policy = r.policy.clone();
    let configured = |k: &str| {
        policy[k]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
    };
    let managed = !user || policy["user"].is_null() || r.owner();
    if !managed {
        r.gap("different session user");
    }
    let mut expected = if managed { configured(key) } else { vec![] };
    let timers = if managed { configured(timers) } else { vec![] };
    let graphical = if user && managed {
        configured("graphical")
    } else {
        vec![]
    };
    let mut names: BTreeSet<_> = expected
        .iter()
        .chain(&timers)
        .chain(&graphical)
        .map(|s| s.to_string())
        .collect();
    if !graphical.is_empty() {
        names.extend(
            [
                "graphical-session.target",
                "chrome-background.service",
                "pi-roam.service",
                "t3code.service",
            ]
            .map(str::to_owned),
        );
    }
    let jobs = timers
        .iter()
        .map(|t| format!("{}.service", t.trim_end_matches(".timer")))
        .collect::<Vec<_>>();
    names.extend(jobs.iter().cloned());
    let list = r.query(
        "systemctl",
        &[
            scope,
            "--no-pager",
            "list-units",
            "--no-legend",
            "--plain",
            "-o",
            "json",
            "--state=failed,auto-restart,auto-restart-queued,error,bad-setting",
        ],
    );
    let problems = match list.and_then(|s| Ok(serde_json::from_str::<Vec<Value>>(&s)?)) {
        Ok(v) => v,
        Err(_) => {
            r.gap(format!("problem unit list unavailable · {next}"));
            vec![]
        }
    };
    for unit in &problems {
        let name = unit["unit"].as_str().unwrap_or("");
        if unit["active"] == "failed" {
            observed += 1;
        }
        if seen.len() >= 32 && !names.contains(name) {
            r.gap("problem unit list truncated");
            continue;
        }
        seen.insert(name);
        let severity = if !user && expected.contains(&name) && unit["active"] == "failed" {
            Fail
        } else {
            Warn
        };
        let why = if unit["active"] == "failed" {
            "failed"
        } else if unit["load"] == "error" || unit["load"] == "bad-setting" {
            "load error"
        } else {
            "restarting"
        };
        let visible = label(name);
        let inspect = if visible == name {
            status(name)
        } else {
            next.into()
        };
        r.issue(severity, "unit", format!("{visible} {why}"), inspect);
        if visible == name {
            names.insert(name.to_owned());
        }
    }
    if observed != failed {
        r.gap("failed unit count changed");
    }
    if observed == 0 && (failed > 0 || state == "degraded") {
        r.issue(Warn, "degraded", "manager degraded", next);
    }
    if user && managed && policy["linger"] == true {
        let linger =
            std::fs::symlink_metadata("/var/lib/systemd/linger/david").is_ok_and(|m| m.is_file());
        r.data["linger_marker"] = json!(linger);
        if !linger {
            r.issue(
                Warn,
                "linger",
                "linger disabled",
                "loginctl show-user david -p Linger",
            );
        }
    }
    if names.is_empty() {
        return Ok(());
    }
    let mut args = vec![
        scope,
        "--timestamp=unix",
        "--no-pager",
        "show",
        "-p",
        "Id,LoadState,ActiveState,SubState,Result,Unit,NRestarts,ConditionResult,ConditionTimestamp,LastTriggerUSec,NextElapseUSecRealtime,ExecMainExitTimestamp,ExecMainCode,ExecMainStatus,SuccessExitStatus,NeedDaemonReload,MemoryCurrent,TasksCurrent,MainPID",
        "--",
    ];
    args.extend(names.iter().map(String::as_str));
    let raw = r.query("systemctl", &args)?;
    let units = raw
        .trim()
        .split("\n\n")
        .map(|block| {
            let p: Props = block.lines().filter_map(|s| s.split_once('=')).collect();
            (get(&p, "Id"), p)
        })
        .collect::<BTreeMap<_, _>>();
    let empty = Props::new();
    let unit = |name: &str| units.get(name).unwrap_or(&empty);
    if !graphical.is_empty() {
        match get(unit("graphical-session.target"), "ActiveState") {
            "active" => {
                r.data["graphical_session"] = json!(true);
                expected.extend(graphical);
            }
            "inactive" => {
                r.data["graphical_session"] = json!(false);
                r.data["not_applicable"] = json!(graphical);
            }
            _ => r.gap("graphical session state"),
        }
    }
    let mut active = 0;
    for &name in expected.iter().chain(&timers) {
        let u = unit(name);
        let state = get(u, "ActiveState");
        let load = get(u, "LoadState");
        if state.is_empty() || load.is_empty() {
            r.gap(format!("missing state for {name}"));
            continue;
        }
        let mut info =
            json!({"ActiveState": state, "LoadState": load, "SubState": get(u, "SubState")});
        for (src, dst) in [
            ("MemoryCurrent", "memory_bytes"),
            ("TasksCurrent", "tasks"),
            ("NRestarts", "restarts"),
        ] {
            if let Ok(n) = number(get(u, src)) {
                info[dst] = json!(n);
            }
        }
        if get(u, "NeedDaemonReload") == "yes" {
            r.issue(
                Warn,
                "reload",
                format!("{name} needs daemon-reload"),
                format!("systemctl {scope} cat -- {name}"),
            );
        }
        if load == "loaded" && state == "active" {
            active += 1;
        } else if !seen.contains(name) {
            let transient =
                matches!(state, "activating" | "deactivating" | "reloading") || skipped(u);
            let severity = if !user && !transient && !timers.contains(&name) {
                Fail
            } else {
                Warn
            };
            r.issue(
                severity,
                "required",
                format!("{name} {load} {state}"),
                status(name),
            );
        }
        if timers.contains(&name) {
            let service = format!("{}.service", name.trim_end_matches(".timer"));
            let job = unit(&service);
            let result = if get(u, "Unit") == service {
                outcome(u, job)
            } else {
                "unverified"
            };
            info["service_observation"] = json!(result);
            info["last_trigger"] = json!(stamp(get(u, "LastTriggerUSec")));
            info["next_realtime_trigger"] = json!(stamp(get(u, "NextElapseUSecRealtime")));
            info["last_service_exit"] = json!(stamp(get(job, "ExecMainExitTimestamp")));
            info["exit_status"] = json!(exit(job));
            if get(u, "Unit") == service && get(job, "LoadState") == "not-found" {
                r.issue(Warn, "missing", format!("missing {service}"), status(name));
            }
            if matches!(result, "failed" | "nonzero_exit") && !seen.contains(service.as_str()) {
                r.issue(
                    Warn,
                    "timer",
                    format!("{service} {result} · trigger source unconfirmed"),
                    format!("journalctl {scope} -u {service} -n 50"),
                );
            }
        }
        r.data["expected_units"][name] = info;
    }
    let total = expected.len() + timers.len();
    r.data["expected_active"] = json!(active);
    r.data["expected_total"] = json!(total);
    r.data["expected_timers"] = json!(timers.len());
    r.fact(format!("required {active}/{total}"));
    if user {
        for name in [
            "chrome-background",
            "pi-roam",
            "t3code",
            "codex-remote-control",
        ] {
            let service = format!("{name}.service");
            if !expected.contains(&service.as_str())
                && !(r.data["graphical_session"] == true && names.contains(&service))
            {
                continue;
            }
            let u = unit(&service);
            let state = if get(u, "LoadState") == "not-found" {
                "not_found"
            } else if get(u, "ActiveState") == "active" && get(u, "SubState") == "running" {
                if number(get(u, "MainPID")).unwrap_or(0) == 0 {
                    r.gap("agent PID");
                    continue;
                }
                "running"
            } else {
                get(u, "ActiveState")
            };
            if state.is_empty() {
                r.gap("agent state");
                continue;
            }
            r.data["agent_services"][name] = json!(state);
        }
        if r.data["agent_services"]["pi-roam"] == "running" && r.data["graphical_session"] == true {
            roam(r)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trigger_is_not_success() {
        let t = Props::from([("LastTriggerUSec", "@10")]);
        let mut job = Props::from([
            ("LoadState", "loaded"),
            ("Result", "success"),
            ("ExecMainExitTimestamp", "@8"),
            ("ExecMainCode", "1"),
            ("ExecMainStatus", "2"),
        ]);
        assert_eq!(outcome(&t, &job), "unverified");
        job.insert("ExecMainExitTimestamp", "@11");
        assert_eq!(outcome(&t, &job), "nonzero_exit");
        job.insert("SuccessExitStatus", "2");
        assert_eq!(outcome(&t, &job), "completed");
        job.insert("Result", "exec-condition");
        job.insert("ConditionTimestamp", "@10");
        assert_eq!(outcome(&t, &job), "skipped");
    }
}
