mod activity;
mod agents;
mod capacity;
mod hardware;
mod history;
mod journal;
mod package;
mod probes;
mod services;

pub(crate) use package::running_executables;
pub(crate) use probes::{boot_files, generation, owner, query};
pub(crate) use services::label;

use crate::{CliError, Outcome, SCHEMA_VERSION, Status};
use serde_json::{Map, Value, json};
use std::{
    collections::BTreeSet,
    fmt::Write,
    ops::RangeInclusive,
    sync::{Arc, OnceLock, mpsc},
    thread,
    time::{Duration, Instant},
};

const TIMEOUT_MS: RangeInclusive<u128> = 1..=30_000;
const SINCE_MS: RangeInclusive<u128> = 1_000..=604_800_000;
const JOURNAL_LIMIT: u64 = 2_000;

pub const HELP: &str = "os doctor [share] [GROUP|ID ...] [--json]

  os doctor                     Issues, inspection commands and coverage gaps
  os doctor list [ID|GROUP]     Catalog of checks (pass selector to show fields)
  os doctor boot                Startup time and slow services
  os doctor storage --details   Generations, closure size and disk usage
  os doctor deployment upgrade  Combine multiple checks without duplicates
  os doctor package NAME        Inspect executable, version, runtime and source
  os doctor share               Redacted status and issue codes only (no private data)

  os doctor all                 Include boot and activity (500 ms sample)
  os doctor ID --details        All measured fields for selected checks
  os doctor journal --since 2h --fields error_entries,by_kind

Options:
  --timeout 3s (1ms–30s) · --config /abs/path|none · --json · --quiet (omit timing)
  journal: --since 1s–168h (default 1h), --limit 1–2000 entries per scope (default 2000)

Coverage = checks with complete data / selected checks. Default timeout: 3s.
Exit codes: 0 ok · 1 warn · 2 fail · 3 incomplete/gap · 64 usage.";

fn parse_duration(s: &str) -> Result<Duration, String> {
    for (unit, scale) in [("ms", 1), ("s", 1_000), ("m", 60_000), ("h", 3_600_000)] {
        if let Some(ms) = s
            .strip_suffix(unit)
            .and_then(|v| v.parse::<u64>().ok())
            .and_then(|v| v.checked_mul(scale))
        {
            return Ok(Duration::from_millis(ms));
        }
    }
    Err("invalid duration; use units ms, s, m, or h (e.g. 500ms, 3s, 2h)".into())
}

#[derive(clap::Args)]
pub struct Args {
    /// Without selectors, only issues and coverage gaps are printed
    #[arg(value_name = "list | share | package | GROUP | ID")]
    selectors: Vec<String>,
    /// Show all measured fields for selected checks
    #[arg(long, short = 'd', conflicts_with = "fields")]
    details: bool,
    /// Show only specific fields for a single check (comma-separated)
    #[arg(long, value_delimiter = ',')]
    fields: Vec<String>,
    /// Journal lookback window (1s–168h; requires journal)
    #[arg(long, value_parser = parse_duration)]
    since: Option<Duration>,
    /// Max journal entries per scope (1–2000; requires journal)
    #[arg(long, value_parser = clap::value_parser!(u64).range(1..=JOURNAL_LIMIT))]
    limit: Option<u64>,
    /// Overall probe budget (1ms–30s)
    #[arg(long, value_parser = parse_duration, default_value = "3s")]
    timeout: Duration,
    /// Absolute path to policy JSON, or 'none'
    #[arg(long, default_value = "/etc/os-doctor.json")]
    config: String,
}

#[derive(Clone, Copy)]
struct Check {
    id: &'static str,
    group: &'static str,
    description: &'static str,
    fields: &'static str,
    probe: fn(&mut Row) -> anyhow::Result<()>,
}

impl Check {
    fn field_list(self) -> impl Iterator<Item = &'static str> {
        self.fields.split_whitespace()
    }
}

macro_rules! check {
    ($group:literal, $id:ident, $module:ident, $purpose:literal, $fields:literal) => {
        Check {
            id: stringify!($id),
            group: $group,
            description: $purpose,
            fields: $fields,
            probe: $module::$id,
        }
    };
}

const CHECKS: &[Check] = &[
    check!(
        "capacity",
        resources,
        probes,
        "load, tasks, RAM, swap, and zram",
        "online_cpus load_1_5_15 load_1_per_cpu tasks blocked_tasks uptime_seconds memory_bytes memory_available_bytes swap_bytes swap_used_bytes zram_logical_bytes zram_ram_bytes"
    ),
    check!(
        "capacity",
        pressure,
        probes,
        "memory and I/O PSI full averages at 10s and 60s",
        "cpu_some memory_some memory_full io_some io_full"
    ),
    check!(
        "capacity",
        limits,
        capacity,
        "cgroups, NOFILE, inotify, and namespaces",
        "controllers in_root_cgroup cpu_quota_cores memory_current memory_cap memory_headroom memory_oom_kill_events limiting_group_oom_kill_events limiting_group_full pids_current pids_cap pids_headroom pids_max_events nofile_soft nofile_hard nofile_soft_below_target inotify_max_user_watches inotify_max_user_instances max_user_namespaces"
    ),
    check!(
        "capacity",
        storage,
        capacity,
        "mounts, free space, inodes, and Nix thresholds",
        "filesystems nix_min_free_bytes nix_target_bytes below_nix_target generation_count profile_generation active_generations booted_generations system_closure_bytes inspect"
    ),
    check!(
        "hardware",
        kernel,
        probes,
        "OOM kills, taint flags, ext4 errors, and NVMe state",
        "release oom_kills_since_boot taint_bits taints ext4_errors_recorded nvme_controllers"
    ),
    check!(
        "hardware",
        power,
        hardware,
        "CPU temperature, battery, and Raspberry Pi voltage",
        "cpu_celsius sensor threshold_celsius threshold_available recent_undervoltage system_batteries battery_percent battery_status battery_action_percent discharging"
    ),
    check!(
        "connectivity",
        network,
        probes,
        "links, default routes, and local Tailscale state without probing the Internet",
        "non_loopback_up running ipv4_defaults ipv6_defaults tailscale_state tailscale_online tailscale_key_expired tailscale_key_remaining_seconds"
    ),
    check!(
        "connectivity",
        clock,
        probes,
        "kernel clock synchronization",
        "synchronized max_error_us boot_grace"
    ),
    check!(
        "services",
        system,
        services,
        "systemd manager, required system units, and timers",
        "manager_state failed_units jobs expected_units expected_active expected_total expected_timers"
    ),
    check!(
        "services",
        user,
        services,
        "user manager, session units, and timers",
        "manager_state failed_units jobs expected_units expected_active expected_total expected_timers graphical_session not_applicable linger_marker agent_services roam_http"
    ),
    check!(
        "services",
        journal,
        journal,
        "recent system and session journal errors and events",
        "scope since until limit_per_scope journals entries_examined error_entries by_kind by_priority groups_omitted top_groups inspect"
    ),
    check!(
        "updates",
        deployment,
        probes,
        "booted system, active system, profile, and boot artifacts",
        "profile_generation nixos_version active_is_booted profile_is_active changed_boot_files device_tree_present"
    ),
    check!(
        "updates",
        upgrade,
        probes,
        "checkout vs cached origin/main, active upgrades, timer and last success",
        "checkout_ahead checkout_behind tracked_edits lock_matches_deployment upgrade_stage elapsed_seconds next_run history_unit latest_outcome failure_hint last_success age_seconds older_events_omitted lock_sha256 input_age_seconds"
    ),
    check!(
        "agents",
        tools,
        agents,
        "PATH and deployed agent executables",
        "expected missing optional agents"
    ),
    check!(
        "agents",
        manifest,
        agents,
        "AGENTS.md, flake.lock match, and Pi Roam plugins",
        "instructions_present lock_matches_deployment plugin_directories distinct_plugin_manifests plugin_problems"
    ),
    check!(
        "agents",
        package,
        package,
        "package NAME: executable, deployment, runtime and input revision",
        "name executable deployed version running_versions input revision inspect"
    ),
    check!(
        "all",
        boot,
        probes,
        "startup time and slow services (on demand)",
        "startup slow_services inspect"
    ),
    check!(
        "all",
        activity,
        activity,
        "CPU, disk, network, and service rates over 500 ms",
        "sample_ms cpu_busy_percent disk_read_bytes_per_second disk_write_bytes_per_second network_rx_bytes_per_second network_tx_bytes_per_second sampled_services"
    ),
];

pub(super) struct Issue {
    pub level: Status,
    pub code: &'static str,
    pub detail: String,
    pub next: String,
}

#[derive(Default)]
struct Context {
    deadline: Option<Instant>,
    fields: Vec<String>,
    policy: OnceLock<(Arc<Value>, bool)>,
    lock: OnceLock<anyhow::Result<Option<String>>>,
    owner: OnceLock<bool>,
}

#[derive(Default)]
pub(super) struct Row {
    context: Arc<Context>,
    pub policy: Arc<Value>,
    pub since: u64,
    pub limit: usize,
    pub details: bool,
    pub package: String,
    pub data: Value,
    pub facts: Vec<String>,
    pub issues: Vec<Issue>,
    pub gaps: Vec<String>,
}

impl Row {
    fn wants(&self, field: &str) -> bool {
        self.details || self.context.fields.iter().any(|name| name == field)
    }

    fn owner(&self) -> bool {
        *self.context.owner.get_or_init(owner)
    }

    pub fn fact(&mut self, value: impl Into<String>) {
        self.facts.push(value.into());
    }

    pub fn issue(
        &mut self,
        level: Status,
        code: &'static str,
        detail: impl Into<String>,
        next: impl Into<String>,
    ) {
        self.issues.push(Issue {
            level,
            code,
            detail: detail.into(),
            next: next.into(),
        });
    }

    pub fn gap(&mut self, reason: impl Into<String>) {
        let reason = reason.into();
        if !self.gaps.contains(&reason) {
            self.gaps.push(reason);
        }
    }

    fn status(&self) -> Status {
        if self.issues.iter().any(|i| i.level == Status::Fail) {
            Status::Fail
        } else if !self.issues.is_empty() {
            Status::Warn
        } else if !self.gaps.is_empty() {
            Status::Gap
        } else {
            Status::Ok
        }
    }
}

fn groups() -> Vec<&'static str> {
    let mut out = Vec::new();
    for c in CHECKS {
        if !out.contains(&c.group) {
            out.push(c.group);
        }
    }
    out
}

fn valid_selectors() -> Vec<String> {
    let mut opts: Vec<String> = groups().into_iter().map(str::to_owned).collect();
    opts.push("default".into());
    opts.extend(CHECKS.iter().map(|c| c.id.to_owned()));
    opts
}

fn catalog(checks: &[Check]) -> Vec<Value> {
    checks
        .iter()
        .map(|c| {
            json!({
                "id": c.id,
                "group": c.group,
                "default": c.group != "all" && c.id != "package",
                "description": c.description,
                "fields": c.field_list().collect::<Vec<_>>(),
            })
        })
        .collect()
}

fn matches_selector(c: &Check, selector: &str) -> bool {
    if c.id == "package" {
        return selector == "package";
    }
    selector == c.id
        || selector == c.group
        || selector == "all"
        || (selector == "default" && c.group != "all")
        || (selector == "agents" && matches!(c.id, "user" | "limits"))
}

fn render_catalog(checks: &[Check], selectors: &[String], as_json: bool) -> String {
    if as_json {
        let doc = json!({
            "schema_version": SCHEMA_VERSION,
            "command": "doctor list",
            "selectors": selectors,
            "groups": groups(),
            "checks": catalog(checks),
        });
        return format!("{doc}\n");
    }
    let show_fields = !selectors.is_empty();
    let mut s = String::from("GROUP          ID            DESCRIPTION\n");
    for c in checks {
        writeln!(s, "{:<14} {:<13} {}", c.group, c.id, c.description).unwrap();
        if show_fields {
            writeln!(s, "  {}", c.fields).unwrap();
        }
    }
    s.push_str("\nUse 'os doctor GROUP' or combine check IDs. 'agents' also includes limits and user. 'all' includes boot and activity. Use 'os doctor package NAME' separately.\n");
    s
}

fn collect(selected: &[Check], args: &Args) -> Vec<Row> {
    let deadline = Instant::now() + args.timeout;
    let context = Arc::new(Context {
        deadline: Some(deadline),
        fields: args.fields.clone(),
        ..Context::default()
    });
    let since = args.since.map_or(3600, |d| d.as_secs());
    let limit = args.limit.unwrap_or(JOURNAL_LIMIT) as usize;
    let details = args.details;
    let (tx, rx) = mpsc::channel();
    for (index, &c) in selected.iter().enumerate() {
        let sender = tx.clone();
        let config = args.config.clone();
        let package = if c.id == "package" {
            args.selectors.last().cloned().unwrap_or_default()
        } else {
            String::new()
        };
        let context = Arc::clone(&context);
        let _ = thread::Builder::new().spawn(move || {
            let (policy, valid) =
                context
                    .policy
                    .get_or_init(|| match probes::load_policy(&config) {
                        Some(v) => (Arc::new(v), true),
                        None => (Arc::new(probes::generic()), false),
                    });
            let valid = *valid;
            let mut r = Row {
                policy: Arc::clone(policy),
                context,
                since,
                limit,
                details,
                package,
                ..Row::default()
            };
            if !valid {
                r.gap("invalid policy or different host · check --config");
            }
            if let Err(e) = (c.probe)(&mut r) {
                r.gap(e.to_string());
            }
            let _ = sender.send((index, r));
        });
    }
    drop(tx);
    let mut rows: Vec<_> = selected.iter().map(|_| None).collect();
    while let Ok((i, r)) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        rows[i] = Some(r);
    }
    rows.into_iter()
        .map(|row| {
            row.unwrap_or_else(|| {
                let mut r = Row::default();
                r.gap("timed out · retry with --timeout 10s");
                r
            })
        })
        .collect()
}

fn selected_data(check: &Check, row: &Row, args: &Args) -> Option<Map<String, Value>> {
    if !args.details && args.fields.is_empty() {
        return None;
    }
    let mut map = Map::new();
    for field in check
        .field_list()
        .filter(|k| args.details || args.fields.iter().any(|v| v == k))
    {
        if let Some(v) = row.data.get(field) {
            map.insert(field.to_owned(), v.clone());
        } else if !args.fields.is_empty() {
            map.insert(field.to_owned(), Value::Null);
        }
    }
    Some(map)
}

fn render_report_json(
    args: &Args,
    share: bool,
    ids: &[String],
    checks: &[Check],
    rows: &[Row],
    status: Status,
    elapsed_ms: Option<u128>,
) -> String {
    let complete = rows.iter().filter(|r| r.gaps.is_empty()).count();
    let mut entries = Vec::with_capacity(checks.len());
    for (c, r) in checks.iter().zip(rows) {
        let mut entry = json!({
            "id": c.id,
            "group": c.group,
            "status": r.status().token(),
        });
        let mut seen = BTreeSet::new();
        let issues: Vec<_> = r.issues.iter()
            .filter(|i| !share || seen.insert((i.level.code(), i.code)))
            .map(|i| {
                let mut issue = json!({"level":i.level.token(), "code":i.code, "id":format!("{}.{}", c.id, i.code)});
                if !share {
                    issue["detail"] = json!(i.detail);
                    issue["next"] = json!(i.next);
                }
                issue
            }).collect();
        entry["issues"] = Value::Array(issues);
        if share {
            entry["has_gaps"] = json!(!r.gaps.is_empty());
        } else {
            if args.fields.is_empty() && (!ids.is_empty() || args.details) {
                entry["facts"] = json!(r.facts);
            }
            if let Some(data) = selected_data(c, r, args) {
                entry["data"] = Value::Object(data);
            }
            entry["gaps"] = json!(r.gaps);
        }
        entries.push(entry);
    }
    let mut doc = json!({
        "schema_version": SCHEMA_VERSION,
        "command": "doctor",
        "share": share,
        "status": status.token(),
        "exit_code": status.code(),
        "coverage": {
            "complete": complete,
            "total": checks.len(),
        },
        "checks": entries,
    });
    if let Some(elapsed_ms) = elapsed_ms {
        doc["duration_ms"] = json!(elapsed_ms);
    }
    format!("{doc}\n")
}

fn render_report_text(
    args: &Args,
    share: bool,
    ids: &[String],
    checks: &[Check],
    rows: &[Row],
    status: Status,
    elapsed_ms: Option<u128>,
) -> String {
    let mut out = String::new();
    let full = rows.iter().filter(|r| r.gaps.is_empty()).count();
    write!(out, "{} · coverage {full}/{}", status.label(), checks.len()).unwrap();
    if let Some(elapsed_ms) = elapsed_ms {
        write!(out, " · {elapsed_ms} ms").unwrap();
    }
    out.push('\n');
    for (c, r) in checks.iter().zip(rows) {
        if (!ids.is_empty() || args.details) && !share && args.fields.is_empty() {
            writeln!(
                out,
                "  {:<11} {:<11} {}",
                c.id,
                r.status().label(),
                r.facts.join(" · ")
            )
            .unwrap();
        }
        if !share && let Some(data) = selected_data(c, r, args) {
            for (field, val) in data {
                match val {
                    Value::Object(map) if field == "expected_units" => {
                        writeln!(out, "    {field}").unwrap();
                        for (name, item) in map {
                            writeln!(out, "      {name}  {}", render_value(&item)).unwrap();
                        }
                    }
                    Value::Array(items) if items.first().is_some_and(Value::is_object) => {
                        writeln!(out, "    {field}").unwrap();
                        for item in items {
                            writeln!(out, "      {}", render_value(&item)).unwrap();
                        }
                    }
                    Value::Null if !args.fields.is_empty() => {
                        writeln!(out, "    {field} = unreported").unwrap();
                    }
                    v => writeln!(out, "    {field} = {}", render_value(&v)).unwrap(),
                }
            }
        }
        let mut codes = BTreeSet::new();
        for issue in &r.issues {
            if share && !codes.insert((issue.level.code(), issue.code)) {
                continue;
            }
            write!(out, "  {} {}.{}", issue.level.label(), c.id, issue.code).unwrap();
            if !share {
                if ids.is_empty() || !args.fields.is_empty() || !r.facts.contains(&issue.detail) {
                    write!(out, " · {}", issue.detail).unwrap();
                }
                write!(out, "\n    -> {}", issue.next).unwrap();
            }
            out.push('\n');
        }
        if !r.gaps.is_empty() {
            write!(out, "  GAP {}", c.id).unwrap();
            if !share {
                write!(out, " · {}", r.gaps.join(" · ")).unwrap();
            }
            out.push('\n');
        }
    }
    out
}

pub fn run(args: Args, as_json: bool, quiet: bool) -> Outcome {
    run_with(args, as_json, quiet, collect)
}

fn run_with(
    args: Args,
    as_json: bool,
    quiet: bool,
    collect: impl FnOnce(&[Check], &Args) -> Vec<Row>,
) -> Outcome {
    let mut ids = args.selectors.as_slice();
    let share = ids.first().is_some_and(|s| s == "share");
    let list = ids.first().is_some_and(|s| s == "list");
    if share || list {
        ids = &ids[1..];
    }
    if !TIMEOUT_MS.contains(&args.timeout.as_millis()) {
        return Outcome::Error(
            CliError::usage("invalid_range", "Timeout must be between 1ms and 30s.")
                .with_valid(["1ms..=30s"])
                .with_hint("Pass e.g. --timeout 3s or --timeout 10s."),
        );
    }
    if args.config != "none" && !args.config.starts_with('/') {
        return Outcome::Error(
            CliError::usage(
                "invalid_config_path",
                format!(
                    "Invalid --config value '{}': must be an absolute path or 'none'.",
                    args.config
                ),
            )
            .with_valid(["/etc/os-doctor.json", "none"])
            .with_hint("Pass an absolute path to a policy JSON file or --config none."),
        );
    }
    if !list && ids.iter().any(|id| id == "package") {
        if ids.len() != 2 || ids[0] != "package" || !package::valid_package_name(&ids[1]) {
            return Outcome::Error(
                CliError::usage(
                    "invalid_package_name",
                    "Expected one executable name without a path.",
                )
                .with_hint("Example: os doctor package t3code"),
            );
        }
        ids = &ids[..1];
    }
    if (share || list) && (!args.fields.is_empty() || args.details) {
        return Outcome::Error(
            CliError::usage(
                "incompatible_flags",
                "'share' and 'list' cannot be combined with --details or --fields.",
            )
            .with_hint("Run 'os doctor --help' for valid option combinations."),
        );
    }
    if let Some(bad) = ids
        .iter()
        .find(|s| !CHECKS.iter().any(|c| matches_selector(c, s)))
    {
        return Outcome::Error(
            CliError::usage("unknown_selector", format!("Unknown selector '{bad}'."))
                .with_valid(valid_selectors())
                .with_hint("Run 'os doctor list' to view all groups and check IDs."),
        );
    }
    let checks: Vec<_> = CHECKS
        .iter()
        .filter(|c| {
            if ids.is_empty() {
                list || (c.group != "all" && c.id != "package")
            } else {
                ids.iter().any(|s| matches_selector(c, s))
            }
        })
        .copied()
        .collect();
    if args.limit.is_some() || args.since.is_some() {
        if list || !checks.iter().any(|c| c.id == "journal") {
            return Outcome::Error(
                CliError::usage(
                    "incompatible_flags",
                    "--since and --limit require selecting the 'journal' check.",
                )
                .with_hint("Example: os doctor journal --since 2h --limit 500"),
            );
        }
        if args
            .since
            .is_some_and(|d| !SINCE_MS.contains(&d.as_millis()))
        {
            return Outcome::Error(
                CliError::usage("invalid_range", "--since must be between 1s and 168h.")
                    .with_valid(["1s..=168h"])
                    .with_hint("Example: os doctor journal --since 2h"),
            );
        }
    }
    if list {
        return Outcome::Stdout(Status::Ok, render_catalog(&checks, ids, as_json));
    }
    if !args.fields.is_empty() {
        if checks.len() != 1 {
            return Outcome::Error(
                CliError::usage(
                    "invalid_fields",
                    "--fields requires selecting exactly one check ID.",
                )
                .with_hint("Example: os doctor resources --fields memory_bytes"),
            );
        }
        let valid_fields: Vec<&str> = checks[0].field_list().collect();
        if let Some(bad) = args
            .fields
            .iter()
            .find(|f| !valid_fields.iter().any(|x| x == f))
        {
            return Outcome::Error(
                CliError::usage(
                    "invalid_fields",
                    format!("Unknown field '{bad}' for check '{}'.", checks[0].id),
                )
                .with_valid(valid_fields)
                .with_hint(format!(
                    "Run 'os doctor list {}' to inspect available fields.",
                    checks[0].id
                )),
            );
        }
    }
    let start = Instant::now();
    let rows = collect(&checks, &args);
    let elapsed_ms = (!quiet && !share).then(|| start.elapsed().as_millis());
    let status = [Status::Fail, Status::Warn, Status::Gap]
        .into_iter()
        .find(|&s| rows.iter().any(|r| r.status() == s))
        .unwrap_or(Status::Ok);
    let out = if as_json {
        render_report_json(&args, share, ids, &checks, &rows, status, elapsed_ms)
    } else {
        render_report_text(&args, share, ids, &checks, &rows, status, elapsed_ms)
    };
    Outcome::Stdout(status, out)
}

fn render_value(v: &Value) -> String {
    match v {
        Value::Array(a) if a.is_empty() => "[]".into(),
        Value::Object(o) if o.is_empty() => "{}".into(),
        Value::Array(a) => a.iter().map(render_value).collect::<Vec<_>>().join(", "),
        Value::Object(o) => o
            .iter()
            .map(|(k, v)| format!("{}({})", k.escape_debug(), render_value(v)))
            .collect::<Vec<_>>()
            .join(" "),
        Value::String(s) => s.escape_debug().to_string(),
        _ => v.to_string(),
    }
}
