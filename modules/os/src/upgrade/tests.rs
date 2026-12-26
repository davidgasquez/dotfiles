// Exercise the full deploy path with real Git and isolated stand-ins for Nix
// and sudo. No CLI option or environment variable redirects production paths.
use super::{
    Args, Execution, Stage, Target, execute,
    git::{Sandbox, Source},
    render_action_output, render_plan_json,
};
use crate::Status;
use anyhow::Result;
use serde_json::Value;
use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::Path,
};

fn script(path: &Path, body: &str) -> Result<()> {
    fs::write(
        path,
        format!("#!/bin/sh\nset -eu\ncd \"${{0%/*}}\"\n{body}\n"),
    )?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755))?;
    Ok(())
}

fn commit(repo: &Sandbox) -> Result<()> {
    repo.git(&["add", "-A"])?;
    repo.git(&[
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "fixture",
    ])?;
    Ok(())
}

fn setup() -> Result<(Sandbox, Sandbox, tempfile::TempDir, Target)> {
    let work = Sandbox::new()?;
    let upstream = Sandbox::new()?;
    fs::write(
        upstream.root().join("flake.lock"),
        r#"{"nodes":{"root":{}},"root":"root","version":7}"#,
    )?;
    fs::write(upstream.root().join("host.nix"), "base\n")?;
    fs::write(upstream.root().join("flake.nix"), "base flake\n")?;
    commit(&upstream)?;
    work.git(&["remote", "add", "origin", upstream.root().to_str().unwrap()])?;
    // Seed main without invoking the updater's preflight on an unborn branch.
    let oid = upstream.git(&["rev-parse", "HEAD"])?;
    let pack = upstream.bytes(&["bundle", "create", "-", "main"])?;
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let bundle = root.join("bundle");
    fs::write(&bundle, pack)?;
    work.git(&["bundle", "unbundle", bundle.to_str().unwrap()])?;
    work.git(&["reset", "--hard", &oid])?;
    work.git(&["update-ref", "refs/remotes/origin/main", &oid])?;
    for name in ["active", "selected"] {
        symlink(work.root(), root.join(name))?;
    }
    symlink(work.root(), root.join("work"))?;
    let target = Target {
        source: Source(work.root().into()),
        host: "test".into(),
        nix: root.join("nix"),
        sudo: root.join("sudo"),
        links: [root.join("active"), root.join("selected")],
    };
    script(&target.sudo, "echo \"$*\" > activated")?;
    Ok((work, upstream, tmp, target))
}

const BUILD: &str = r#"
if [ "$1" = store ]; then
  test -f "$5/flake.lock"
  read -r line < "$5/host.nix"
  echo "$line" > exported
  echo /nix/store/00000000000000000000000000000000-source
  exit
fi
test "$1 $2 $3 $4 $5" = "build --no-link --no-update-lock-file --print-out-paths --profile"
test "$7" = "path:/nix/store/00000000000000000000000000000000-source#nixosConfigurations.test.config.system.build.toplevel"
echo /nix/store/00000000000000000000000000000000-nixos-system-test-1
"#;

fn run_stage(target: &Target, stage: Stage, cached: bool) -> Result<String> {
    let args = Args {
        action: Some(stage),
        cached,
        sync_clean: !cached && stage != Stage::Source,
        refresh: false,
        dry_run: false,
        details: false,
    };
    match execute(&args, target, true)? {
        Execution::Action(report) => Ok(render_action_output(&report, false)),
        _ => panic!("expected action execution"),
    }
}

#[test]
fn refresh_build_and_activate_exact_output() -> Result<()> {
    let (work, up, tmp, target) = setup()?;
    script(&target.nix, BUILD)?;
    fs::write(up.root().join("host.nix"), "remote\n")?;
    commit(&up)?;
    let before = work.git(&["rev-parse", "HEAD"])?;
    let root = tmp.path();
    let src_out = run_stage(&target, Stage::Source, true)?;
    assert_eq!(
        src_out,
        "/nix/store/00000000000000000000000000000000-source\n"
    );
    assert_eq!(fs::read_to_string(root.join("exported"))?, "base\n");
    fs::write(work.root().join("untracked"), "private")?;
    let build_out = run_stage(&target, Stage::Build, false)?;
    assert_eq!(
        build_out,
        "/nix/store/00000000000000000000000000000000-nixos-system-test-1\n"
    );
    assert_eq!(fs::read_to_string(root.join("exported"))?, "remote\n");
    assert_eq!(work.git(&["rev-parse", "HEAD"])?, before);
    assert!(!root.join("activated").exists());
    fs::remove_file(work.root().join("untracked"))?;
    let switch_args = Args {
        action: Some(Stage::Switch),
        cached: false,
        sync_clean: true,
        refresh: false,
        dry_run: false,
        details: false,
    };
    let Execution::Action(report) = execute(&switch_args, &target, true)? else {
        panic!("expected action execution");
    };
    // The stand-in records the request without changing either system link.
    assert!(render_action_output(&report, false).contains("mismatch"));
    assert_eq!(report.status(), Status::Fail);
    let json_out: Value = serde_json::from_str(&render_action_output(&report, true))?;
    assert_eq!(json_out["action"], "switch");
    assert_eq!(json_out["fast_forwarded"], true);
    assert_eq!(json_out["activated"], false);
    assert_eq!(
        json_out["system_path"],
        "/nix/store/00000000000000000000000000000000-nixos-system-test-1"
    );
    assert_eq!(
        work.git(&["rev-parse", "HEAD"])?,
        up.git(&["rev-parse", "HEAD"])?
    );
    assert_eq!(
        fs::read_to_string(root.join("activated"))?,
        "-n nixos-rebuild switch --store-path /nix/store/00000000000000000000000000000000-nixos-system-test-1\n"
    );
    Ok(())
}

#[test]
fn stale_or_failed_candidates_never_activate() -> Result<()> {
    let (work, _up, tmp, target) = setup()?;
    let lock = fs::File::open(work.root())?;
    lock.try_lock()?;
    script(&target.nix, BUILD)?;
    assert!(run_stage(&target, Stage::Switch, true).is_err());
    drop(lock);
    for marker in ["index.lock", "MERGE_HEAD", "BISECT_START"] {
        let file = work.root().join(".git").join(marker);
        fs::write(&file, "")?;
        assert!(run_stage(&target, Stage::Switch, true).is_err());
        fs::remove_file(file)?;
    }
    for change in [
        "exit 2",
        "echo edit > work/host.nix",
        "echo invalid",
        "rm selected",
    ] {
        script(&target.nix, &format!("{BUILD}\n{change}"))?;
        assert!(run_stage(&target, Stage::Switch, true).is_err(), "{change}");
    }
    assert!(!tmp.path().join("activated").exists());
    Ok(())
}

#[test]
fn conflicts_and_failed_fetch_never_fall_back_to_cached_main() -> Result<()> {
    let (work, up, tmp, target) = setup()?;
    script(&target.nix, BUILD)?;
    fs::write(up.root().join("host.nix"), "upstream\n")?;
    commit(&up)?;
    fs::write(work.root().join("host.nix"), "local\n")?;
    assert!(
        run_stage(&target, Stage::Switch, false)
            .unwrap_err()
            .to_string()
            .contains("host.nix")
    );
    assert_eq!(fs::read_to_string(work.root().join("host.nix"))?, "local\n");
    fs::write(work.root().join("host.nix"), "base\n")?;
    work.git(&["remote", "set-url", "origin", "/missing-origin"])?;
    assert!(run_stage(&target, Stage::Switch, false).is_err());
    assert!(!tmp.path().join("exported").exists());
    assert!(!tmp.path().join("activated").exists());
    assert!(run_stage(&target, Stage::Build, true).is_ok());
    Ok(())
}

#[test]
fn dry_run_performs_cached_preview_without_fetch_build_sync_or_activation() -> Result<()> {
    let (work, up, tmp, target) = setup()?;
    script(&target.nix, "exit 99")?;
    fs::write(up.root().join("host.nix"), "remote\n")?;
    commit(&up)?;
    // Advance cached origin/main via bundle, then break remote URL to prove no fetch occurs.
    let remote_oid = up.git(&["rev-parse", "HEAD"])?;
    let pack = up.bytes(&["bundle", "create", "-", "main"])?;
    let bundle = tmp.path().join("up.bundle");
    fs::write(&bundle, pack)?;
    work.git(&["bundle", "unbundle", bundle.to_str().unwrap()])?;
    work.git(&["update-ref", "refs/remotes/origin/main", &remote_oid])?;
    work.git(&["remote", "set-url", "origin", "/missing-origin"])?;
    let before = work.git(&["rev-parse", "HEAD"])?;

    for stage in [Stage::Source, Stage::Build, Stage::Switch] {
        let args = Args {
            action: Some(stage),
            cached: false,
            sync_clean: stage != Stage::Source,
            refresh: false,
            dry_run: true,
            details: true,
        };
        let Execution::Plan(report) = execute(&args, &target, true)? else {
            panic!("dry-run must return Plan");
        };
        assert!(report.merged.is_ok());
        let json: Value = serde_json::from_str(&render_plan_json(&args, Status::Ok, &report))?;
        assert_eq!(json["mode"], "dry_run");
        assert_eq!(json["dry_run"], true);
        assert_eq!(json["combinable"], true);
        assert_eq!(json["would_mutate"]["fetch"], true);
        assert_eq!(json["would_mutate"]["activate"], stage == Stage::Switch);
    }

    // Repository HEAD, nix exports, and activation marker must all remain untouched.
    assert_eq!(work.git(&["rev-parse", "HEAD"])?, before);
    assert!(!tmp.path().join("exported").exists());
    assert!(!tmp.path().join("activated").exists());

    // Local conflict against cached origin/main must still be detected in dry-run.
    fs::write(work.root().join("host.nix"), "conflicting-local\n")?;
    let conflict_args = Args {
        action: Some(Stage::Switch),
        cached: false,
        sync_clean: true,
        refresh: false,
        dry_run: true,
        details: true,
    };
    let Execution::Plan(report) = execute(&conflict_args, &target, true)? else {
        panic!("dry-run must return Plan");
    };
    let err = report
        .merged
        .as_ref()
        .err()
        .expect("expected merge conflict");
    assert_eq!(err.code, "merge_conflict");
    assert_eq!(err.status, Status::Fail);
    assert!(err.message.contains("host.nix"));
    let json: Value = serde_json::from_str(&render_plan_json(&conflict_args, err.status, &report))?;
    assert_eq!(json["combinable"], false);
    assert_eq!(json["error"]["code"], "merge_conflict");
    assert!(json["details"]["trees"].get("merged").is_none());
    Ok(())
}

#[test]
fn three_way_merge_preserves_local_edits_and_rejects_changed_pin_sources() -> Result<()> {
    let s = Sandbox::new()?;
    let tree = |network: &str, language: &str, time: u64, repo: &str| -> Result<String> {
        let lock = serde_json::json!({"version":7, "root":"root", "nodes":{
            "root":{"inputs":{"editor":"editor"}},
            "editor":{"locked":{"type":"github","owner":"example","repo":repo,
                "rev":format!("rev-{time}"),"narHash":format!("hash-{time}"),"lastModified":time}}
        }});
        s.set_file(
            "host.nix",
            format!("{network}\naudio\nzone\ntheme\n{language}\n").as_bytes(),
        )?;
        s.set_file("flake.lock", &serde_json::to_vec(&lock)?)?;
        s.git(&["write-tree"])
    };
    let base = tree("base", "en", 10, "editor")?;
    let remote = tree("remote", "en", 30, "editor")?;
    let local = tree("base", "en-GB", 20, "editor")?;
    let (merged, policy) = super::lock::merge(&s, &base, &remote, &local)?;
    assert_eq!(policy, super::LockPolicy::MergedByNode);
    let read = |file: &str| s.git(&["cat-file", "blob", &format!("{merged}:{file}")]);
    assert_eq!(read("host.nix")?, "remote\naudio\nzone\ntheme\nen-GB");
    let lock: Value = serde_json::from_str(&read("flake.lock")?)?;
    assert_eq!(lock["nodes"]["editor"]["locked"]["rev"], "rev-30");
    let fork = tree("base", "en-GB", 20, "fork")?;
    let err = super::lock::merge(&s, &base, &remote, &fork).unwrap_err();
    assert_eq!(super::classify_error(err).code, "lock_conflict");
    Ok(())
}

fn refresh_args() -> Args {
    Args {
        action: None,
        cached: false,
        sync_clean: false,
        refresh: false,
        dry_run: false,
        details: false,
    }
}

const REFRESH: &str = r#"
test "$#" = 5
test "$1 $2 $3 $4" = "flake update --refresh --flake"
dir=${5#path:}
test -f "$dir/flake.nix"
read -r upstream < "$dir/flake.nix"
read -r local < "$dir/host.nix"
echo "$upstream $local" > resolved
echo '{"version":7,"root":"root","nodes":{"root":{"inputs":{"a":"a","b":"b"}},"a":{"locked":{"rev":"1234567890ab"}},"b":{"flake":false,"original":{"ref":"v1"},"locked":{"rev":"abcdef123456"}}}}' > "$dir/flake.lock"
"#;

#[test]
fn refresh_uses_merged_sources_and_only_writes_the_lock_when_dirty() -> Result<()> {
    for dirty in [false, true] {
        let (work, up, tmp, target) = setup()?;
        script(&target.nix, REFRESH)?;
        let head = work.git(&["rev-parse", "HEAD"])?;
        fs::write(up.root().join("flake.nix"), "remote\n")?;
        commit(&up)?;
        let local = if dirty { "local" } else { "base" };
        fs::write(work.root().join("host.nix"), format!("{local}\n"))?;
        let Execution::Refreshed(report) = execute(&refresh_args(), &target, true)? else {
            panic!("expected refresh")
        };
        let doc: Value = serde_json::from_str(&report.render(true))?;
        assert_eq!(doc["inputs"], 2);
        assert_eq!(doc["refs"], serde_json::json!(["b@v1"]));
        assert_eq!(doc["lock_changed"], true);
        assert_eq!(doc["fast_forwarded"], !dirty);
        assert_eq!(doc["activated"], false);
        assert_eq!(
            fs::read_to_string(tmp.path().join("resolved"))?,
            format!("remote {local}\n")
        );
        assert!(!tmp.path().join("activated").exists());
        assert_eq!(work.git(&["rev-parse", "HEAD"])? == head, dirty);
        assert_eq!(
            fs::read_to_string(work.root().join("host.nix"))?,
            format!("{local}\n")
        );
        assert_eq!(work.git(&["diff", "--cached", "--name-only"])?, "");
        let Execution::Refreshed(retry) = execute(&refresh_args(), &target, true)? else {
            panic!()
        };
        assert_eq!(
            serde_json::from_str::<Value>(&retry.render(true))?["lock_changed"],
            false
        );
    }
    Ok(())
}

#[test]
fn refresh_never_publishes_a_failed_or_stale_resolution() -> Result<()> {
    let (work, up, tmp, target) = setup()?;
    let head = work.git(&["rev-parse", "HEAD"])?;
    let lock = work.root().join("flake.lock");
    let original = fs::read(&lock)?;
    fs::write(up.root().join("flake.nix"), "remote\n")?;
    commit(&up)?;
    let mut args = refresh_args();
    args.dry_run = true;
    let Execution::Plan(plan) = execute(&args, &target, true)? else {
        panic!()
    };
    let doc: Value = serde_json::from_str(&render_plan_json(&args, Status::Ok, &plan))?;
    assert_eq!(doc["would_mutate"]["write_lock"], true);
    assert_eq!(doc["would_mutate"]["activate"], false);
    assert_eq!(work.git(&["rev-parse", "origin/main"])?, head);
    args.dry_run = false;
    for failure in [
        "exit 2",
        "echo invalid > \"$dir/flake.lock\"",
        "echo edited > work/host.nix",
    ] {
        script(&target.nix, &format!("{REFRESH}\n{failure}"))?;
        assert!(execute(&args, &target, true).is_err());
        assert_eq!(fs::read(&lock)?, original);
        assert_eq!(work.git(&["rev-parse", "HEAD"])?, head);
    }
    script(
        &target.nix,
        &format!("{REFRESH}\necho edited > work/flake.lock"),
    )?;
    assert!(execute(&args, &target, true).is_err());
    assert_eq!(fs::read_to_string(lock)?, "edited\n");
    assert!(!tmp.path().join("activated").exists());
    Ok(())
}

#[test]
fn refresh_switch_builds_once_and_only_publishes_a_verified_snapshot() -> Result<()> {
    for fail in ["exit 2", "echo race > work/host.nix", ""] {
        let (work, upstream, tmp, target) = setup()?;
        fs::write(upstream.root().join("flake.nix"), "remote\n")?;
        commit(&upstream)?;
        fs::write(work.root().join("host.nix"), "local\n")?;
        let lock = work.root().join("flake.lock");
        let before = fs::read(&lock)?;
        let args = Args {
            action: Some(Stage::Switch),
            refresh: true,
            details: true,
            ..refresh_args()
        };
        let driver = format!(
            r#"
if [ "$1" = flake ]; then
  test ! -f resolved
  {REFRESH}
  exit
fi
if [ "$1" = store ]; then
  read -r line < "$5/flake.lock"
  echo "$line" > built-lock
else
  test ! -f built
  echo once > built
fi
{BUILD}
{fail}
"#
        );
        script(&target.nix, &driver)?;
        let out = execute(&args, &target, true);
        let root = tmp.path();
        assert_eq!(fs::read_to_string(root.join("resolved"))?, "remote local\n");
        assert_eq!(fs::read_to_string(root.join("exported"))?, "local\n");
        if fail.is_empty() {
            let Execution::Action(action) = out? else {
                panic!()
            };
            assert_eq!(fs::read(&lock)?, fs::read(root.join("built-lock"))?);
            assert_ne!(before, fs::read(&lock)?);
            assert!(root.join("activated").exists());
            assert_eq!(
                action.refresh.unwrap().changes,
                ["a ∅ → 1234567890", "b ∅ → abcdef1234"]
            );
        } else {
            assert!(out.is_err());
            assert_eq!(fs::read(&lock)?, before);
            assert!(!root.join("activated").exists());
        }
    }
    Ok(())
}

#[test]
fn combined_plan_does_not_run_nix_or_touch_checkout() -> Result<()> {
    let (work, _, tmp, target) = setup()?;
    let args = Args {
        action: Some(Stage::Switch),
        refresh: true,
        dry_run: true,
        ..refresh_args()
    };
    let Execution::Plan(plan) = execute(&args, &target, true)? else {
        panic!()
    };
    let doc: Value = serde_json::from_str(&render_plan_json(&args, Status::Ok, &plan))?;
    for key in ["update_all_inputs", "write_lock", "activate", "build"] {
        assert_eq!(doc["would_mutate"][key], true);
    }
    assert!(work.git(&["status", "--porcelain"])?.is_empty());
    assert!(!tmp.path().join("activated").exists());
    Ok(())
}

#[test]
fn upgrade_includes_the_packaged_driver_but_ignores_live_siblings() -> Result<()> {
    let (work, up, tmp, target) = setup()?;
    let driver = "modules/agents/pi-roam/plugins/browser/driver/browser.mjs";
    let sibling = format!("{driver}.bak");
    let file = work.root().join(driver);
    fs::create_dir_all(file.parent().unwrap())?;
    fs::write(&file, "untracked")?;
    fs::write(work.root().join(&sibling), "local")?;
    script(
        &target.nix,
        &format!("if [ \"$1\" = store ]; then cp -R \"$5/.\" exported-tree; fi\n{BUILD}"),
    )?;
    let exported = tmp.path().join("exported-tree");
    let run = || -> Result<_> {
        if exported.exists() {
            fs::remove_dir_all(&exported)?;
        }
        run_stage(&target, Stage::Source, true)?;
        Ok(exported.join(driver))
    };
    assert!(!run()?.exists());
    work.git(&["add", "-N", driver, &sibling])?;
    assert_eq!(fs::read_to_string(run()?)?, "untracked");
    assert!(!exported.join(&sibling).exists());
    commit(&work)?;
    assert_eq!(fs::read_to_string(run()?)?, "untracked");
    fs::write(&file, "edited")?;
    assert_eq!(fs::read_to_string(run()?)?, "edited");
    fs::create_dir_all(up.root().join(driver).parent().unwrap())?;
    fs::write(up.root().join(driver), "upstream")?;
    commit(&up)?;
    let err = run_stage(&target, Stage::Switch, false).unwrap_err();
    assert_eq!(super::classify_error(err).code, "merge_conflict");
    assert!(!tmp.path().join("activated").exists());
    Ok(())
}
