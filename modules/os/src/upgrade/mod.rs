mod deploy;
mod git;
mod lock;
mod verify;

use crate::{CliError, Outcome, SCHEMA_VERSION, Status};
use anyhow::{Context, Result};
use clap::ValueEnum;
use deploy::{Snapshot, Target};
use git::Sandbox;
use lock::LockPolicy;
use serde_json::{Value, json};
use std::{fmt::Write, process::Stdio, time::Instant};

fn progress(quiet: bool) -> Stdio {
    if quiet {
        Stdio::null()
    } else {
        Stdio::inherit()
    }
}

const MAX_TEXT_PATHS: usize = 6;
const MAX_JSON_PATHS: usize = 100;

pub const HELP: &str = "os upgrade [source|build|switch] [OPTIONS]

  os upgrade                   Fetch origin/main and refresh every input in flake.lock
  os upgrade --dry-run         Preview the cached merge without changing anything
  os upgrade source            Import merged sources into the Nix store
  os upgrade build             Build without activating
  os upgrade switch            Build, activate with sudo -n and verify
  os upgrade switch --refresh  Refresh all inputs and switch to that exact build

Refresh includes non-flake repositories. Fast-forward a clean main when possible.
Only flake.lock is written on a dirty checkout. Plain upgrade never activates.
Source, build and switch fetch origin/main and use the merged lock by default.
Source and build print only the store path to stdout.

  --refresh     Switch only. Save the updated lock after a successful build.
  --cached      Skip fetching. Cannot combine with --refresh or --sync-clean.
  --sync-clean  Fast-forward a clean main after building.
  --dry-run     Use cached origin/main. No fetch, resolution, build or activation.
  --details/-d  Plan details or switch timings and package changes. Alone implies --dry-run.
  --json        Structured output
  --quiet/-q    Omit external progress

The index selects paths (including git add -N). Disk supplies their contents.
Local changes to .github, README.md, AGENTS.md and live Pi Roam plugins are
excluded. The browser driver embedded in the standalone skill is included.
Exit codes: 0 OK · 1 warning · 2 failed or blocked · 3 incomplete · 64 usage.";

#[derive(Clone, Copy, Debug, ValueEnum, PartialEq, Eq)]
pub(super) enum Stage {
    Source,
    Build,
    Switch,
}

impl Stage {
    fn name(self) -> &'static str {
        match self {
            Self::Source => "source",
            Self::Build => "build",
            Self::Switch => "switch",
        }
    }
}

#[derive(clap::Args)]
pub struct Args {
    /// Omit to refresh all NixOS inputs. Explicit stages use the merged lock.
    action: Option<Stage>,
    /// Refresh all inputs before switching.
    #[arg(long, requires = "action", conflicts_with = "cached")]
    refresh: bool,
    /// Skip git fetch and use cached origin/main
    #[arg(long, requires = "action", conflicts_with = "sync_clean")]
    cached: bool,
    /// Fast-forward clean local main after a successful build or switch
    #[arg(long, requires = "action")]
    sync_clean: bool,
    /// Preview the action against cached origin/main with no fetch, build, or activation
    #[arg(long)]
    dry_run: bool,
    /// Show commits, trees, changed paths, and flake.lock policy (plan or --dry-run)
    #[arg(long, short = 'd')]
    details: bool,
}

fn blocked<T>(code: &'static str, message: impl Into<String>, hint: &str) -> Result<T> {
    Err(CliError::new(Status::Fail, code, message)
        .with_hint(hint)
        .into())
}

fn classify_error(err: anyhow::Error) -> CliError {
    err.downcast::<CliError>()
        .unwrap_or_else(|e| CliError::new(Status::Gap, "incomplete", format!("{e:#}")))
}

struct CommitSummary {
    head: String,
    remote: String,
    ahead: u64,
    behind: u64,
}

struct MergedPlan {
    tree: String,
    lock_policy: LockPolicy,
    changes_vs_origin: Vec<String>,
}

struct PlanReport {
    commits: CommitSummary,
    untracked: usize,
    base_tree: String,
    local_tree: String,
    remote_tree: String,
    upstream_paths: Vec<String>,
    local_paths: Vec<String>,
    merged: Result<MergedPlan, CliError>,
}

struct ActionReport {
    action: Stage,
    host: String,
    tree: String,
    source_path: String,
    system_path: Option<String>,
    cached: bool,
    sync_clean: bool,
    fast_forwarded: bool,
    verification: Option<verify::Report>,
    refresh: Option<lock::Refresh>,
}

enum Execution {
    Refreshed(lock::Refresh),
    Plan(Box<PlanReport>),
    Action(Box<ActionReport>),
}

fn format_path_preview(out: &mut String, label: &str, paths: &[String]) {
    if paths.is_empty() {
        return;
    }
    let mut names = paths
        .iter()
        .take(MAX_TEXT_PATHS)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    if paths.len() > MAX_TEXT_PATHS {
        write!(names, " ... +{}", paths.len() - MAX_TEXT_PATHS).unwrap();
    }
    writeln!(out, "  {label} ({}) · {names}", paths.len()).unwrap();
}

fn bounded_paths_json(paths: &[String]) -> Value {
    json!({
        "total": paths.len(),
        "truncated": paths.len() > MAX_JSON_PATHS,
        "items": &paths[..paths.len().min(MAX_JSON_PATHS)],
    })
}

fn execute(args: &Args, target: &Target, quiet_stderr: bool) -> Result<Execution> {
    let s = Sandbox::new().context("failed to create temporary Git workspace")?;
    let source = &target.source;
    let start = Instant::now();
    let refresh = !args.dry_run && (args.action.is_none() || args.refresh);
    let action = args.action.filter(|_| !args.dry_run);
    let _lock = if refresh || action == Some(Stage::Switch) {
        let dir = std::fs::File::open(&source.0)?;
        if let Err(e) = dir.try_lock() {
            match e {
                std::fs::TryLockError::WouldBlock => {
                    return blocked(
                        "lock_busy",
                        "another upgrade is already running",
                        "lslocks -o COMMAND,PID,PATH | grep /etc/nixos",
                    );
                }
                std::fs::TryLockError::Error(e) => return Err(e.into()),
            }
        }
        Some(dir)
    } else {
        None
    };

    let systems = target.systems()?;
    let clean = !args.dry_run && (refresh || args.sync_clean) && source.clean(&s)?;
    if !args.dry_run && !args.cached {
        source.fetch(&s, quiet_stderr)?;
    }
    let refs = source.refs(&s)?;
    let tree = |rev: &str| source.text(&s, &["rev-parse", "--verify", &format!("{rev}^{{tree}}")]);
    let base = tree(&refs.base)?;
    let remote = tree(&refs.remote)?;
    s.import_trees(source, &base, &remote)?;
    let local = s.snapshot(source, &base)?;
    let merge = lock::merge(&s, &base, &remote, &local);
    let before = Snapshot {
        refs,
        base_tree: base,
        local,
        systems,
        clean,
    };
    if !args.dry_run {
        let (merged, _) = merge?;
        let mut update = refresh
            .then(|| lock::resolve(target, &s, &before, &merged, quiet_stderr))
            .transpose()?;
        let Some(action) = action else {
            let mut update = update.context("missing input resolution")?;
            target.verify_snapshot(&s, &before)?;
            lock::publish(&mut update, target, &s, &before, &remote, quiet_stderr)?;
            return Ok(Execution::Refreshed(update));
        };

        let tree = update.as_ref().map_or(merged, |u| u.tree.clone());
        let build = Instant::now();
        let (source_path, system_path) = target.prepare(&s, &tree, action, quiet_stderr)?;
        let ready = Instant::now();
        let baseline = (action == Stage::Switch).then(|| verify::Baseline::capture(target));
        target.verify_snapshot(&s, &before)?;
        let fast_forwarded = if let Some(update) = &mut update {
            lock::publish(update, target, &s, &before, &remote, quiet_stderr)?;
            update.fast_forwarded
        } else {
            args.sync_clean
                && before.clean
                && source.fast_forward(&s, &before.refs, quiet_stderr)?
        };
        let verification = if let Some(baseline) = baseline {
            let candidate = system_path.as_deref().context("missing switch candidate")?;
            let activate = Instant::now();
            target.activate(candidate, quiet_stderr)?;
            let timings = args
                .details
                .then(|| [build - start, ready - build, activate.elapsed()]);
            Some(baseline.verify(target, &before.systems[0], candidate, timings))
        } else {
            None
        };
        return Ok(Execution::Action(Box::new(ActionReport {
            action,
            host: target.host.clone(),
            tree,
            source_path,
            system_path,
            cached: args.cached,
            sync_clean: args.sync_clean,
            fast_forwarded,
            verification,
            refresh: update,
        })));
    }

    let refs = &before.refs;
    let counts = source.text(
        &s,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{}...{}", refs.head, refs.remote),
        ],
    )?;
    let (ahead, behind) = counts.split_once('\t').context("failed to count commits")?;
    let commits = CommitSummary {
        head: refs.head.clone(),
        remote: refs.remote.clone(),
        ahead: ahead.parse().context("invalid ahead commit count")?,
        behind: behind.parse().context("invalid behind commit count")?,
    };
    let untracked = source.untracked(&s)?;
    let upstream_paths = s.diff(&before.base_tree, &remote)?;
    let local_paths = s.diff(&before.base_tree, &before.local)?;
    let merged = match merge {
        Ok((merged_tree, lock_policy)) => {
            let changes_vs_origin = s.diff(&remote, &merged_tree)?;
            target.verify_snapshot(&s, &before)?;
            Ok(MergedPlan {
                tree: merged_tree,
                lock_policy,
                changes_vs_origin,
            })
        }
        Err(e) => Err(classify_error(e)),
    };

    Ok(Execution::Plan(Box::new(PlanReport {
        commits,
        untracked,
        base_tree: before.base_tree,
        local_tree: before.local,
        remote_tree: remote,
        upstream_paths,
        local_paths,
        merged,
    })))
}

fn render_plan_text(args: &Args, r: &PlanReport) -> String {
    let mode = if let Some(action) = args.action {
        format!("DRY-RUN {} · cached origin/main", action.name())
    } else {
        "DRY-RUN refresh · cached origin/main".into()
    };
    let mut out = format!("{mode} · no fetch, build or activation\n");
    if args.action.is_none() || args.refresh {
        out.push_str("  Would refresh all NixOS inputs and write flake.lock. New versions are not resolved here.\n");
    }
    match &r.merged {
        Err(err) => {
            let heading = if err.status == Status::Fail {
                "BLOCKED"
            } else {
                "INCOMPLETE"
            };
            writeln!(out, "{heading} [{}] · {}", err.code, err.message).unwrap();
            if let Some(hint) = &err.hint {
                writeln!(out, "  hint: {hint}").unwrap();
            }
        }
        Ok(merged) => {
            if r.local_paths.is_empty() && r.upstream_paths.is_empty() {
                writeln!(
                    out,
                    "COMBINABLE · no Nix input changes relative to origin/main"
                )
                .unwrap();
            } else {
                writeln!(
                out,
                "COMBINABLE · paths changed from common base\n  origin/main {} · local {} · result vs origin/main {}",
                r.upstream_paths.len(),
                r.local_paths.len(),
                merged.changes_vs_origin.len()
            )
            .unwrap();
            }
            if r.untracked > 0 {
                writeln!(
                    out,
                    "  Excluded from plan · {} untracked. Run 'git add -N' to include new files.",
                    r.untracked
                )
                .unwrap();
            }
        }
    }
    if args.details {
        let c = &r.commits;
        writeln!(
            out,
            "  main {} · origin/main {} · unique commits {} local, {} remote",
            &c.head[..10],
            &c.remote[..10],
            c.ahead,
            c.behind
        )
        .unwrap();
        writeln!(
            out,
            "  trees · base {} · local {} · origin {}",
            &r.base_tree[..10],
            &r.local_tree[..10],
            &r.remote_tree[..10]
        )
        .unwrap();
        format_path_preview(&mut out, "origin/main from base", &r.upstream_paths);
        format_path_preview(&mut out, "local from base", &r.local_paths);
        if let Ok(m) = &r.merged {
            writeln!(
                out,
                "  flake.lock {} · result tree {} (ephemeral)",
                m.lock_policy.label(),
                &m.tree[..10]
            )
            .unwrap();
            format_path_preview(&mut out, "result vs origin/main", &m.changes_vs_origin);
        }
    }
    out
}

fn render_plan_json(args: &Args, status: Status, r: &PlanReport) -> String {
    let mut doc = json!({
        "schema_version": SCHEMA_VERSION,
        "command": "upgrade",
        "mode": "dry_run",
        "action": args.action.map_or("refresh", Stage::name),
        "dry_run": args.dry_run,
        "source": "cached_origin_main",
        "status": status.token(),
        "exit_code": status.code(),
        "combinable": status == Status::Ok,
    });
    doc["would_mutate"] = json!({
        "action": args.action.map_or("refresh", Stage::name),
        "fetch": !args.cached,
        "update_all_inputs": args.action.is_none() || args.refresh,
        "write_lock": args.action.is_none() || args.refresh,
        "store_add": args.action.is_some(),
        "build": matches!(args.action, Some(Stage::Build | Stage::Switch)),
        "fast_forward_if_clean": args.sync_clean || args.action.is_none() || args.refresh,
        "activate": args.action == Some(Stage::Switch),
    });
    let mut counts = json!({
        "upstream": r.upstream_paths.len(),
        "local": r.local_paths.len(),
        "untracked": r.untracked,
    });
    if let Ok(m) = &r.merged {
        counts["result_vs_origin"] = json!(m.changes_vs_origin.len());
        doc["lock_policy"] = json!(m.lock_policy.token());
    }
    doc["counts"] = counts;
    if args.details {
        let mut details = json!({
            "trees": {
                "base": r.base_tree,
                "local": r.local_tree,
                "remote": r.remote_tree,
            },
            "paths": {
                "upstream": bounded_paths_json(&r.upstream_paths),
                "local": bounded_paths_json(&r.local_paths),
            },
        });
        let c = &r.commits;
        details["commits"] = json!({
            "head": c.head,
            "remote": c.remote,
            "ahead": c.ahead,
            "behind": c.behind,
        });
        if let Ok(m) = &r.merged {
            details["trees"]["merged"] = json!(m.tree);
            details["paths"]["result_vs_origin"] = bounded_paths_json(&m.changes_vs_origin);
        }
        doc["details"] = details;
    }
    if let Err(err) = &r.merged {
        doc["error"] = err.to_json_body();
    }
    format!("{doc}\n")
}

impl ActionReport {
    fn status(&self) -> Status {
        self.verification.as_ref().map_or(Status::Ok, |v| v.status)
    }
}

fn render_action_output(report: &ActionReport, as_json: bool) -> String {
    if as_json {
        let doc = json!({
            "schema_version": SCHEMA_VERSION,
            "command": "upgrade",
            "mode": "execute",
            "action": report.action.name(),
            "dry_run": false,
            "status": report.status().token(),
            "exit_code": report.status().code(),
            "host": report.host,
            "cached": report.cached,
            "sync_clean": report.sync_clean,
            "tree": report.tree,
            "source_path": report.source_path,
            "system_path": report.system_path,
            "fast_forwarded": report.fast_forwarded,
            "activated": report.verification.as_ref().is_some_and(|v| v.active),
            "verification": report.verification.as_ref().map(|v| &v.data),
            "input_changes": report.refresh.as_ref().map(|u| &u.changes),
            "input_refs": report.refresh.as_ref().map(|u| &u.refs),
        });
        return format!("{doc}\n");
    }
    // Preserve exact service stdout contract for plain source/build.
    match report.action {
        Stage::Source => format!("{}\n", report.source_path),
        Stage::Build => format!("{}\n", report.system_path.as_deref().unwrap_or_default()),
        Stage::Switch => {
            let mut out = report
                .refresh
                .as_ref()
                .map_or_else(String::new, lock::Refresh::summary);
            if let Some(v) = &report.verification {
                out.push_str(&v.text);
            }
            out
        }
    }
}

pub fn run(mut args: Args, as_json: bool, quiet: bool) -> Outcome {
    // Preserve the established read-only shorthand for inspecting a merge.
    args.dry_run |= args.details && args.action.is_none();
    if args.refresh && args.action != Some(Stage::Switch) {
        return Outcome::Error(
            CliError::usage("incompatible_flags", "--refresh requires switch.")
                .with_hint("Use 'os upgrade' to refresh without activating."),
        );
    }
    if args.sync_clean && args.action == Some(Stage::Source) {
        return Outcome::Error(
            CliError::usage(
                "incompatible_flags",
                "--sync-clean requires 'build' or 'switch'.",
            )
            .with_valid(["build", "switch"])
            .with_hint("Example: os upgrade build --sync-clean"),
        );
    }
    if args.details && matches!(args.action, Some(Stage::Source | Stage::Build)) && !args.dry_run {
        return Outcome::Error(
            CliError::usage("incompatible_flags", "--details requires a plan or switch.")
                .with_hint("Run 'os upgrade --details' or pass '--dry-run --details'."),
        );
    }
    if !args.dry_run && !crate::doctor::owner() {
        return Outcome::Error(
            CliError::usage(
                "owner_required",
                "Run mutating 'os upgrade' actions as david. Only activation uses sudo.",
            )
            .with_hint("Use 'os upgrade --dry-run' for a read-only preview."),
        );
    }
    match Target::current().and_then(|target| execute(&args, &target, as_json || quiet)) {
        Ok(Execution::Refreshed(report)) => Outcome::Stdout(Status::Ok, report.render(as_json)),
        Ok(Execution::Action(report)) => {
            Outcome::Stdout(report.status(), render_action_output(&report, as_json))
        }
        Ok(Execution::Plan(report)) => {
            let status = report
                .merged
                .as_ref()
                .err()
                .map_or(Status::Ok, |err| err.status);
            let out = if as_json {
                render_plan_json(&args, status, &report)
            } else {
                render_plan_text(&args, &report)
            };
            Outcome::Stdout(status, out)
        }
        Err(err) => Outcome::Error(classify_error(err)),
    }
}

#[cfg(test)]
mod tests;
