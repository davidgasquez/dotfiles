use super::{Row, probes::field};
use crate::Status::Warn;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

const DONE: &str = "39f53479d3a045ac8e11786248231fbf";
const SUCCESS: &str = "7ad2d189f7e94e70a38c781354912448";
const SKIP: &str = "0e4284a0caca4bfc81c0bb6786972673";
const FAIL: &str = "be02cf6855d2428ba40df7e9d022f03d";
const FAILURE: &str = "d9b373ed55a64feb8242e02dbe79a49c";
const OLD: u64 = 72 * 3600;

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

pub(super) fn freshness(r: &mut Row, inputs: &Value) -> Result<()> {
    let now = now()?;
    let mut ages = Vec::new();
    for (name, date) in inputs
        .as_object()
        .context("missing inputTimes in /etc/os-doctor.json")?
    {
        let ts = date
            .as_u64()
            .filter(|n| *n > 0 && *n <= now)
            .context("invalid input timestamp · timedatectl status")?;
        ages.push(now - ts);
        r.data["input_age_seconds"][name] = json!(now - ts);
    }
    let age = ages.into_iter().min().context("no deployed inputs")?;
    r.fact(format!("newest input {} h ago", age / 3600));
    if age > OLD {
        r.issue(
            Warn,
            "inputs",
            "all inputs older than 72 h",
            "git -C /etc/nixos log -1 -- flake.lock",
        );
    }
    Ok(())
}

pub(super) fn status(r: &mut Row) {
    if r.policy["lockSha256"].is_string() {
        super::agents::deployed_lock(r);
    }
    let checkout = r.query(
        "git",
        &[
            "--no-lazy-fetch",
            "--no-optional-locks",
            "-C",
            "/etc/nixos",
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v2",
            "--branch",
            "--no-renames",
            "--untracked-files=no",
        ],
    );
    match checkout {
        Ok(status) => checkout_status(r, &status),
        Err(_) => r.gap("checkout · git -C /etc/nixos status -sb"),
    }
    if r.policy["upgrade"] == true
        && let Err(e) = schedule(r)
    {
        r.gap(format!("{e} · systemctl status nixos-upgrade.timer"));
    }
    if r.data["upgrade_stage"].is_null() {
        match manual(r) {
            Ok(Some((stage, elapsed))) => running(r, stage, Some(elapsed)),
            Ok(None) => r.data["upgrade_stage"] = json!("idle"),
            Err(_) => r.gap("upgrade lock · lslocks -o COMMAND,PID,PATH | grep /etc/nixos"),
        }
    }
}

fn checkout_status(r: &mut Row, status: &str) {
    let edits = status.lines().filter(|l| !l.starts_with('#')).count();
    r.data["tracked_edits"] = json!(edits);
    let counts = status.lines().find_map(|s| {
        let (a, b) = s.strip_prefix("# branch.ab +")?.split_once(" -")?;
        Some((a.parse::<u64>().ok()?, b.parse::<u64>().ok()?))
    });
    if let Some((ahead, behind)) = counts
        && status.lines().any(|l| l == "# branch.upstream origin/main")
    {
        r.data["checkout_ahead"] = json!(ahead);
        r.data["checkout_behind"] = json!(behind);
        r.fact(if ahead == 0 && behind == 0 {
            "HEAD at cached origin/main".into()
        } else {
            format!("HEAD {ahead} ahead, {behind} behind cached origin/main")
        });
    } else {
        r.gap("no tracking data for origin/main · git -C /etc/nixos branch -vv");
    }
    if edits > 0 {
        r.fact(format!("{edits} tracked edits"));
    }
}

fn running(r: &mut Row, stage: &str, elapsed: Option<u64>) {
    r.data["upgrade_stage"] = json!(stage);
    if let Some(seconds) = elapsed {
        r.data["elapsed_seconds"] = json!(seconds);
        r.fact(format!("{stage} · {seconds}s"));
    } else {
        r.fact(stage);
    }
}

fn schedule(r: &mut Row) -> Result<()> {
    let output = r.query(
        "systemctl",
        &[
            "--timestamp=unix",
            "show",
            "nixos-upgrade.service",
            "nixos-upgrade.timer",
            "-p",
            "Id,ActiveState,SubState,StateChangeTimestamp,ExecMainStartTimestamp,NextElapseUSecRealtime",
        ],
    )?;
    read_schedule(r, &output, now()?)
}

fn read_schedule(r: &mut Row, output: &str, now: u64) -> Result<()> {
    for unit in output.trim().split("\n\n") {
        let state = field(unit, "ActiveState=")?;
        match field(unit, "Id=")? {
            "nixos-upgrade.timer" if state != "active" => r.fact("automatic timer inactive"),
            "nixos-upgrade.timer" => {
                if let Ok(next) = field(unit, "NextElapseUSecRealtime=@") {
                    let ts = next.parse::<u64>()?;
                    r.data["next_run"] = json!(ts);
                    r.fact(format!(
                        "next in {} min",
                        ts.saturating_sub(now).div_ceil(60)
                    ));
                } else {
                    r.gap("next run · systemctl list-timers nixos-upgrade.timer");
                }
            }
            "nixos-upgrade.service"
                if matches!(state, "activating" | "active" | "deactivating") =>
            {
                // ExecCondition waits for connectivity before the main process exists.
                let (stage, timestamp) = if field(unit, "SubState=").ok() == Some("condition") {
                    ("waiting for network", "StateChangeTimestamp=@")
                } else {
                    ("automatic upgrade", "ExecMainStartTimestamp=@")
                };
                let elapsed = field(unit, timestamp)
                    .ok()
                    .and_then(|s| s.parse().ok())
                    .and_then(|start| now.checked_sub(start));
                running(r, stage, elapsed);
                r.fact("→ systemctl status nixos-upgrade.service");
            }
            _ => (),
        }
    }
    Ok(())
}

// The existing directory lock identifies the updater without a PID file or daemon.
// Only expose recognized operations, never arbitrary command lines.
fn lock_owner(path: &std::path::Path) -> Result<Option<u32>> {
    use std::os::unix::fs::MetadataExt;
    let m = path.metadata()?;
    let key = format!(
        "{:02x}:{:02x}:{}",
        libc::major(m.dev()),
        libc::minor(m.dev()),
        m.ino()
    );
    Ok(std::fs::read_to_string("/proc/locks")?
        .lines()
        .find_map(|line| {
            let mut words = line.split_whitespace();
            if words.nth(1)? != "FLOCK" || words.nth(1)? != "WRITE" {
                return None;
            }
            let pid = words.next()?.parse().ok()?;
            (words.next()? == key).then_some(pid)
        }))
}

fn manual(r: &Row) -> Result<Option<(&'static str, u64)>> {
    let Some(pid) = lock_owner(std::path::Path::new("/etc/nixos"))? else {
        return Ok(None);
    };
    let pid = pid.to_string();
    let procs = r.query(
        "ps",
        &["-p", &pid, "--ppid", &pid, "-o", "pid=,etimes=,comm="],
    )?;
    let mut elapsed = None;
    let mut stage = "upgrade";
    for line in procs.lines() {
        let mut words = line.split_whitespace();
        let id = words.next().context("missing pid")?;
        let secs = words.next().context("missing process age")?;
        if id == pid {
            elapsed = Some(secs.parse()?);
            continue;
        }
        stage = match words.next() {
            Some("timeout") => "fetch",
            Some("git") => "Git",
            Some("sudo") => "activation",
            Some("nix") => {
                let args = std::fs::read(format!("/proc/{id}/cmdline")).unwrap_or_default();
                match args.split(|b| *b == 0).nth(1) {
                    Some(b"flake") => "input refresh",
                    Some(b"build") => "build",
                    _ => "Nix",
                }
            }
            _ => stage,
        };
    }
    Ok(elapsed.map(|s| (stage, s)))
}

pub(super) fn check(r: &mut Row) -> Result<()> {
    let filters = [DONE, SUCCESS, SKIP, FAIL, FAILURE].map(|s| format!("MESSAGE_ID={s}"));
    let mut args = vec![
        "--system",
        "--no-pager",
        "-r",
        "-n",
        "129",
        "-o",
        "json",
        "--output-fields=MESSAGE_ID,JOB_RESULT,INVOCATION_ID,_PID,UNIT",
        "_PID=1",
        "UNIT=nixos-upgrade.service",
    ];
    args.extend(filters.iter().map(String::as_str));
    analyze(r, &r.query("journalctl", &args)?, now()?)
}

#[derive(Default)]
struct Run {
    id: String,
    done: bool,
    success: Option<u64>,
    failed: bool,
    skipped: bool,
}

fn analyze(r: &mut Row, text: &str, now: u64) -> Result<()> {
    // Newest event first. A skipped ExecCondition can still produce JOB_RESULT=done.
    let mut runs: Vec<Run> = Vec::new();
    r.data["history_unit"] = json!("nixos-upgrade.service");
    r.data["older_events_omitted"] = json!(text.lines().count() > 128);
    for line in text.lines().take(128) {
        let e: Value = serde_json::from_str(line).context("unreadable systemd journal entry")?;
        ensure!(
            e["_PID"] == "1" && e["UNIT"] == "nixos-upgrade.service",
            "unverified event source"
        );
        let Some(id) = e["INVOCATION_ID"].as_str().filter(|s| !s.is_empty()) else {
            r.gap("event missing invocation ID");
            continue;
        };
        let index = runs.iter().position(|v| v.id == id).unwrap_or_else(|| {
            runs.push(Run {
                id: id.into(),
                ..Run::default()
            });
            runs.len() - 1
        });
        let run = &mut runs[index];
        match e["MESSAGE_ID"].as_str().unwrap_or_default() {
            DONE => run.done = e["JOB_RESULT"] == "done",
            SUCCESS => {
                run.success = e["__REALTIME_TIMESTAMP"]
                    .as_str()
                    .and_then(|s| s.parse::<u64>().ok())
                    .map(|n| n / 1_000_000);
            }
            SKIP => run.skipped = true,
            FAIL | FAILURE => run.failed = true,
            _ => r.gap("unknown event"),
        }
    }
    for (i, run) in runs.iter().enumerate() {
        if i == 0 {
            r.data["latest_outcome"] = json!(if run.failed {
                "failed"
            } else if run.skipped {
                "skipped"
            } else if run.done && run.success.is_some() {
                "completed"
            } else {
                "unverified"
            });
        }
        if run.failed {
            if i == 0 {
                let mut hint = String::from("journalctl -u nixos-upgrade.service");
                if run.id.len() == 32 && run.id.bytes().all(|b| b.is_ascii_hexdigit()) {
                    hint.push_str(&format!(" --invocation={}", run.id));
                }
                r.data["failure_hint"] = json!(hint);
                r.issue(Warn, "failed", "latest automatic upgrade failed", hint);
            }
        } else if run.skipped {
            if i == 0 {
                r.fact("latest run skipped");
            }
        } else if run.done
            && let Some(ts) = run.success
        {
            let age = now
                .checked_sub(ts)
                .context("timestamp in the future · timedatectl status")?;
            r.data["last_success"] = json!(ts);
            r.data["age_seconds"] = json!(age);
            r.fact(format!("last automatic success {} min ago", age / 60));
            if age > OLD && !runs[0].failed {
                r.issue(
                    Warn,
                    "stale",
                    "no success in 72 h",
                    "systemctl status nixos-upgrade.timer",
                );
            }
            return Ok(());
        } else if i == 0 {
            r.gap("latest run unverified");
        }
    }
    r.gap("no confirmed success in 128 events · journalctl -u nixos-upgrade.service -n 50");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_condition_is_active_before_exec_start() -> Result<()> {
        let mut r = Row::default();
        let unit = "Id=nixos-upgrade.service\nActiveState=activating\nSubState=condition\nExecMainStartTimestamp=\n";
        read_schedule(&mut r, unit, 100)?;
        assert_eq!(r.data["upgrade_stage"], "waiting for network");
        assert!(r.data["elapsed_seconds"].is_null());
        read_schedule(&mut r, &format!("{unit}StateChangeTimestamp=@70"), 100)?;
        assert_eq!(r.data["elapsed_seconds"], 30);
        Ok(())
    }

    #[test]
    fn only_observe_an_existing_upgrade_lock() -> Result<()> {
        if !std::path::Path::new("/proc/locks").exists() {
            return Ok(());
        }
        let dir = tempfile::tempdir()?;
        let file = std::fs::File::open(dir.path())?;
        assert_eq!(lock_owner(dir.path())?, None);
        file.try_lock()?;
        assert_eq!(lock_owner(dir.path())?, Some(std::process::id()));
        Ok(())
    }

    #[test]
    fn checkout_reports_only_counts_for_the_expected_remote() {
        let mut r = Row::default();
        checkout_status(
            &mut r,
            "# branch.upstream origin/main\n# branch.ab +1 -2\n1 .M private",
        );
        assert_eq!(r.data["checkout_ahead"], 1);
        assert_eq!(r.data["checkout_behind"], 2);
        assert_eq!(r.data["tracked_edits"], 1);
        assert!(!r.facts.join(" ").contains("private"));
        let mut r = Row::default();
        checkout_status(&mut r, "# branch.upstream fork/main\n# branch.ab +0 -0");
        assert!(!r.gaps.is_empty());
    }

    fn event(id: &str, kind: &str) -> String {
        serde_json::json!({
            "_PID": "1",
            "UNIT": "nixos-upgrade.service",
            "MESSAGE_ID": kind,
            "INVOCATION_ID": id,
            "JOB_RESULT": "done",
            "__REALTIME_TIMESTAMP": "10000000"
        })
        .to_string()
    }

    #[test]
    fn failed_upgrade_points_to_its_journal_invocation() {
        let id = "0123456789abcdef0123456789abcdef";
        for (raw, suffix) in [
            (id, format!(" --invocation={id}")),
            ("bad; id", String::new()),
        ] {
            let mut r = Row::default();
            analyze(&mut r, &event(raw, FAIL), 20).unwrap();
            assert_eq!(
                r.issues[0].next,
                format!("journalctl -u nixos-upgrade.service{suffix}")
            );
        }
    }

    #[test]
    fn only_a_paired_completion_counts() {
        for (id, extra, ok) in [
            ("a", None, true),
            ("b", None, false),
            ("a", Some(SKIP), false),
            ("a", Some(FAIL), false),
        ] {
            let mut r = Row::default();
            let mut lines = vec![event("a", DONE), event(id, SUCCESS)];
            if let Some(kind) = extra {
                lines.push(event("a", kind));
            }
            analyze(&mut r, &lines.join("\n"), 20).unwrap();
            assert_eq!(r.gaps.is_empty(), ok);
        }
    }
}
