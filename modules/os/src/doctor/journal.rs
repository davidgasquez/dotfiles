use super::{
    Row,
    probes::{field, value},
    services::{display_label, template_family},
};
use crate::Status::Warn;
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const IDS: [&str; 8] = [
    "d9b373ed55a64feb8242e02dbe79a49c",
    "be02cf6855d2428ba40df7e9d022f03d",
    "5eb03494b6584870a536b337290809b3",
    "fe6faa94e7774663a0da52717891d8ef",
    "d989611b15e44c9dbf31e3c81256e4ed",
    "fc2e22bc6ee647b6b90729ab34a250b1",
    "a596d6fe7bfa4994828e72309e95d61e",
    "e9bf28e6e834481bb6f48f548ad13606",
];

fn timestamp(v: &Value) -> Result<u64> {
    let micros = v["__REALTIME_TIMESTAMP"]
        .as_str()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|n| *n > 0)
        .context("journal timestamp")?;
    Ok(micros / 1_000_000)
}

fn unit_ref(v: &Value) -> Option<(&'static str, &str)> {
    if v["_TRANSPORT"] == "kernel" {
        return None;
    }
    let sys = v["_SYSTEMD_UNIT"].as_str().unwrap_or("");
    let usr = v["_SYSTEMD_USER_UNIT"].as_str().unwrap_or("");
    if v["_PID"] == "1"
        && let Some(name) = v["UNIT"].as_str().filter(|s| !s.is_empty())
    {
        Some(("system", name))
    } else if usr == "init.scope"
        && let Some(name) = v["USER_UNIT"].as_str().filter(|s| !s.is_empty())
    {
        Some(("user", name))
    } else if !usr.is_empty() {
        Some(("user", usr))
    } else if !sys.is_empty() {
        Some(("system", sys))
    } else {
        None
    }
}

// Match only metadata from trusted senders. Never request MESSAGE or emit identifiers.
fn classify(v: &Value) -> (String, &'static str) {
    let sys = v["_SYSTEMD_UNIT"].as_str().unwrap_or("");
    let usr = v["_SYSTEMD_USER_UNIT"].as_str().unwrap_or("");
    let manager = v["_PID"] == "1" || usr == "init.scope";
    let kernel = v["_TRANSPORT"] == "kernel";
    let source = if kernel {
        "kernel".into()
    } else if let Some((scope, name)) = unit_ref(v) {
        format!("{scope}:{}", display_label(name))
    } else {
        "other".into()
    };
    let kind = match IDS.iter().position(|id| v["MESSAGE_ID"] == *id) {
        Some(0) if manager && v["UNIT_RESULT"] == "oom-kill" => "oom_failure",
        Some(0) if manager => "unit_failure",
        Some(1) if manager => "start_failure",
        Some(2) if manager => "restart_scheduled",
        Some(3) if manager => "oom_kill",
        Some(4) if manager || sys == "systemd-oomd.service" => "oomd_kill",
        Some(5) if sys == "systemd-coredumpd.service" || sys.starts_with("systemd-coredump@") => {
            "coredump"
        }
        Some(6 | 7) if sys == "systemd-journald.service" => "journal_loss",
        _ if kernel => "kernel_error",
        _ => "error",
    };
    (source, kind)
}

fn recent(
    r: &mut Row,
    scope: &str,
    start: u64,
    now: u64,
    limit: usize,
    events: &mut Vec<Value>,
) -> Result<()> {
    let flag = format!("--{scope}");
    // --boot=0 fails on a readable, empty user journal. A match can return
    // zero entries while preserving journalctl's errors for access failures.
    let id = value("/proc/sys/kernel/random/boot_id").replace('-', "");
    let boot = if id.is_empty() {
        "--boot=0".to_owned()
    } else {
        format!("_BOOT_ID={id}")
    };
    let first = r.query(
        "journalctl",
        &[
            &flag,
            "--no-pager",
            &boot,
            "-n+1",
            "-o",
            "json",
            "--output-fields=PRIORITY",
        ],
    )?;
    let first = first.trim();
    if first.is_empty() {
        if scope == "user" {
            r.data["journals"][scope] = json!({"entries_examined": 0, "oldest_entry": Value::Null});
            return Ok(());
        }
        anyhow::bail!("no journal entries for current boot");
    }
    let oldest = timestamp(&serde_json::from_str(first).context("invalid journal entry")?)?;
    if scope == "system" {
        let up = field(&value("/proc/uptime"), "")?.parse::<f64>()? as u64;
        if oldest > start.max(now.saturating_sub(up)) + 120 {
            r.gap("journal retention shorter than requested window");
        }
    }
    let filters = IDS.map(|id| format!("MESSAGE_ID={id}"));
    let bounds = [
        format!("--since=@{start}"),
        format!("--until=@{now}.999999"),
        (limit + 1).to_string(),
    ];
    let mut args = vec![
        &flag[..],
        "--no-pager",
        "--boot=0",
        &bounds[0],
        &bounds[1],
        "-r",
        "-n",
        &bounds[2],
        "-o",
        "json",
        "--output-fields=PRIORITY,MESSAGE_ID,_TRANSPORT,_PID,_SYSTEMD_UNIT,_SYSTEMD_USER_UNIT,UNIT,USER_UNIT,UNIT_RESULT",
        "PRIORITY=0",
        "PRIORITY=1",
        "PRIORITY=2",
        "PRIORITY=3",
        "+",
    ];
    args.extend(filters.iter().map(String::as_str));
    let before = events.len();
    for (n, line) in r.query("journalctl", &args)?.lines().enumerate() {
        if n >= limit {
            let hint = if limit < super::JOURNAL_LIMIT as usize {
                "increase --limit or reduce --since"
            } else {
                "reduce --since"
            };
            r.gap(format!("{scope} truncated at {limit} entries · {hint}"));
            break;
        }
        match serde_json::from_str::<Value>(line) {
            Ok(e) if timestamp(&e).is_ok() => events.push(e),
            _ => r.gap("invalid journal entry"),
        }
    }
    r.data["journals"][scope] =
        json!({"entries_examined": events.len() - before, "oldest_entry": oldest});
    Ok(())
}

pub fn journal(r: &mut Row) -> Result<()> {
    let now = time::OffsetDateTime::now_utc().unix_timestamp() as u64;
    let since = r.since;
    let limit = r.limit;
    let start = now.saturating_sub(since);
    let mut events = Vec::new();
    for scope in ["system", "user"] {
        if let Err(e) = recent(r, scope, start, now, limit, &mut events) {
            r.gap(format!("{e} · journalctl --{scope} -b -n 1"));
        }
    }
    if r.data["journals"].is_null() {
        return Ok(());
    }
    r.data["scope"] = json!("system_and_invoking_user_current_boot");
    r.data["since"] = json!(start);
    r.data["until"] = json!(now);
    r.data["limit_per_scope"] = json!(limit);
    summarize(r, &events, now)
}

fn summarize(r: &mut Row, events: &[Value], now: u64) -> Result<()> {
    let since = r.since;
    let restart_window = since.min(300);
    let mut groups = BTreeMap::new();
    let mut kinds = BTreeMap::new();
    let mut priorities = BTreeMap::new();
    let mut restarts = BTreeMap::new();
    let (mut errors, mut oom, mut crashes) = (0, 0, 0);
    for e in events {
        let (source, kind) = classify(e);
        let Some(pri) = e["PRIORITY"]
            .as_str()
            .and_then(|v| v.parse::<u8>().ok())
            .filter(|n| *n < 8)
        else {
            r.gap("journal priority");
            continue;
        };
        if pri <= 3 {
            errors += 1;
        } else if matches!(kind, "error" | "kernel_error") {
            continue;
        }
        if kind == "journal_loss" {
            r.gap("journal reported dropped entries");
        }
        let ts = timestamp(e)?;
        let age = now.saturating_sub(ts);
        if age <= 900 {
            match kind {
                "oom_failure" | "oom_kill" | "oomd_kill" => oom += 1,
                "coredump" => crashes += 1,
                "restart_scheduled" if age <= restart_window && source.ends_with(".service") => {
                    if let Some((scope, name)) = unit_ref(e) {
                        *restarts.entry((scope, name)).or_insert(0) += 1;
                    }
                }
                _ => (),
            }
        }
        let entry = groups.entry((source, kind)).or_insert((0, ts, ts));
        entry.0 += 1;
        entry.1 = entry.1.min(ts);
        entry.2 = entry.2.max(ts);
        *kinds.entry(kind).or_insert(0) += 1;
        *priorities.entry(pri).or_insert(0) += 1;
    }
    let window = if since < 900 {
        format!("{since}s")
    } else {
        "15min".into()
    };
    if oom > 0 {
        r.issue(
            Warn,
            "recent_oom",
            format!("{oom} recent OOM entries"),
            format!("journalctl -b --since=-{window} -g 'oom|out of memory|killed process'"),
        );
    }
    if crashes > 0 {
        r.issue(
            Warn,
            "recent_crash",
            format!("{crashes} crash{}", if crashes == 1 { "" } else { "es" }),
            format!("coredumpctl list --since=-{window}"),
        );
    }
    for ((scope, name), n) in restarts {
        if n < 3 {
            continue;
        }
        let visible = display_label(name);
        let target = match template_family(name) {
            Some((prefix, suffix)) => format!("'{prefix}@*{suffix}'"),
            None => visible.to_string(),
        };
        r.issue(
            Warn,
            "restart_burst",
            format!("{scope}:{visible} · {n} restarts scheduled in {restart_window}s"),
            format!("journalctl --{scope} -b --since=-{restart_window}s -u {target}"),
        );
    }
    let mut top = groups.into_iter().collect::<Vec<_>>();
    top.sort_by_key(|(_, v)| std::cmp::Reverse(v.0));
    r.data["groups_omitted"] = json!(top.len().saturating_sub(20));
    r.data["top_groups"] = json!(
        top.into_iter()
            .take(20)
            .map(|((source, kind), (count, first, last))| {
                json!({"source": source, "kind": kind, "count": count, "first": first, "last": last})
            })
            .collect::<Vec<_>>()
    );
    r.data["entries_examined"] = json!(events.len());
    r.data["error_entries"] = json!(errors);
    let inspect = format!("journalctl -b --since=-{since}s -p err");
    r.data["inspect"] = json!(inspect);
    r.data["by_kind"] = json!(kinds);
    r.data["by_priority"] = json!(priorities);
    r.fact(format!(
        "{errors} priority 0–3 entries in {since}s · {} examined",
        events.len()
    ));
    if errors > 0 && r.issues.is_empty() && !r.details {
        r.fact(format!("→ {inspect}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_commands_match_the_scope_and_window() {
        let mut r = Row {
            since: 60,
            ..Row::default()
        };
        let mut events = vec![
            json!({"MESSAGE_ID":IDS[5], "_SYSTEMD_UNIT":"systemd-coredump@1.service",
                "PRIORITY":"3", "__REALTIME_TIMESTAMP":"10000000"}),
            json!({"MESSAGE_ID":IDS[3], "_PID":"1",
                "PRIORITY":"3", "__REALTIME_TIMESTAMP":"10000000"}),
        ];
        for name in ["example.service", "private;id.service", "-bad.service"] {
            events.extend(vec![
                json!({"MESSAGE_ID":IDS[2], "_SYSTEMD_USER_UNIT":"init.scope",
                "USER_UNIT":name, "PRIORITY":"6", "__REALTIME_TIMESTAMP":"10000000"});
                3
            ]);
        }
        summarize(&mut r, &events, 20).unwrap();
        assert_eq!(r.issues.len(), 3);
        assert!(r.issues[0].next.starts_with("journalctl -b --since=-60s"));
        assert_eq!(r.issues[1].next, "coredumpctl list --since=-60s");
        assert_eq!(
            r.issues[2].next,
            "journalctl --user -b --since=-60s -u example.service"
        );
    }

    #[test]
    fn untrusted_oom_ids_and_private_unit_names() {
        let mut v = json!({"MESSAGE_ID": IDS[3], "_SYSTEMD_UNIT": "app-secret.service"});
        assert_eq!(classify(&v), ("system:other-unit".into(), "error"));
        v["_PID"] = json!("1");
        assert_eq!(classify(&v).1, "oom_kill");
    }

    #[test]
    fn count_restarts_per_instance_but_only_show_the_template() {
        let restart = |unit: &str| {
            json!({"MESSAGE_ID": IDS[2], "_PID": "1",
            "UNIT": unit, "PRIORITY": "6", "__REALTIME_TIMESTAMP": "10000000"})
        };
        let mut events = vec![restart("worker@private.service"); 2];
        events.push(restart("worker@other.service"));
        let mut r = Row {
            since: 60,
            ..Row::default()
        };
        summarize(&mut r, &events, 20).unwrap();
        assert!(r.issues.is_empty());
        events.push(restart("worker@private.service"));
        summarize(&mut r, &events, 20).unwrap();
        assert_eq!(r.issues.len(), 1);
        assert!(r.issues[0].detail.contains("worker@.service"));
        assert!(r.issues[0].next.ends_with("-u 'worker@*.service'"));
        assert!(!r.data.to_string().contains("private"));
    }
}
