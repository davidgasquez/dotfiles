use serde_json::Value;
use std::process::Command;

fn run(args: &str, code: i32) -> String {
    let out = Command::new(env!("CARGO_BIN_EXE_os"))
        .args(args.split_whitespace())
        .output()
        .unwrap();
    let (stdout, stderr) = (
        String::from_utf8(out.stdout).unwrap(),
        String::from_utf8(out.stderr).unwrap(),
    );
    assert_eq!(out.status.code(), Some(code), "{args}: {stdout} {stderr}");
    if code == 64 {
        assert!(stdout.is_empty(), "{args} wrote stdout: {stdout}");
        stderr
    } else {
        assert!(stderr.is_empty(), "{args} wrote stderr: {stderr}");
        stdout
    }
}

#[test]
fn help_and_discovery() {
    for arg in [
        "",
        "--help",
        "schema",
        "doctor --help",
        "upgrade --help",
        "doctor list",
    ] {
        assert!(!run(arg, 0).is_empty(), "{arg}");
    }
}

#[test]
fn usage_errors_are_structured_and_cannot_activate() {
    for arg in [
        "demo",
        "upgrade --demo merge",
        "upgrade --apply",
        "upgrade --sync-clean",
        "upgrade --cached",
        "upgrade --fetch",
        "upgrade --refresh",
        "upgrade build --refresh",
        "upgrade source --refresh",
        "upgrade switch --refresh --cached",
        "update --fetch",
        "upgrade build --details",
        "doctor --demo ok",
        "doctor missing",
        "doctor package",
        "doctor package ../bin",
        "doctor package bad;name",
        "doctor package a b",
        "doctor list share",
    ] {
        let err = run(arg, 64);
        assert!(err.starts_with("error["), "{arg}: {err}");
        assert!(err.contains("hint:"), "{arg}: {err}");
    }

    // Structured JSON errors on stderr include valid_options and hint.
    let err_json: Value = serde_json::from_str(&run("doctor missing --json", 64)).unwrap();
    assert_eq!(err_json["schema_version"], 1);
    assert_eq!(err_json["error"]["code"], "unknown_selector");
    assert_eq!(err_json["error"]["exit_code"], 64);
    assert!(
        err_json["error"]["valid_options"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "resources")
    );
    assert!(err_json["error"]["hint"].is_string());

    let field_err: Value =
        serde_json::from_str(&run("doctor resources --fields bad --json", 64)).unwrap();
    assert_eq!(field_err["error"]["code"], "invalid_fields");
    assert!(
        field_err["error"]["valid_options"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "memory_bytes")
    );

    let clap_err: Value = serde_json::from_str(&run("upgrade nope --json", 64)).unwrap();
    assert_eq!(clap_err["error"]["code"], "invalid_arguments");
    assert!(
        clap_err["error"]["valid_options"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "build")
    );
}

#[test]
fn selectors_deduplicate_and_keep_catalog_order() {
    let list: Value =
        serde_json::from_str(&run("doctor list storage capacity resources --json", 0)).unwrap();
    let ids: Vec<_> = list["checks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["resources", "pressure", "limits", "storage"]);
}

#[test]
fn reject_invalid_options_before_probing_or_building() {
    for input in [
        "doctor resources --fields bad",
        "doctor share resources --fields memory_bytes",
        "doctor --timeout 0s",
        "doctor journal --limit 0",
        "doctor resources --since 2h",
        "upgrade source --sync-clean",
        "upgrade build --cached --sync-clean",
    ] {
        run(input, 64);
    }
}

#[test]
fn catalog_matches_the_public_groups() {
    let all = run("doctor list all", 0);
    for marker in [
        "memory_available_bytes",
        "missing optional agents",
        "latest_outcome",
        "expected_units",
        "top_groups",
        "sampled_services",
    ] {
        assert!(all.contains(marker), "missing '{marker}'");
    }
    let default = run("doctor list default", 0);
    assert!(!default.contains("sampled_services"));
    for id in ["tools", "manifest", "limits", "user"] {
        assert!(run("doctor list agents", 0).contains(id));
    }

    let list_json: Value = serde_json::from_str(&run("doctor list --json", 0)).unwrap();
    assert_eq!(list_json["checks"].as_array().unwrap().len(), 18);
    assert!(!default.contains("slow_services"));
    assert!(all.contains("slow_services"));
}

#[test]
fn bare_invocation_shows_help_in_both_formats() {
    assert_eq!(run("", 0), run("--help", 0));
    let doc: Value = serde_json::from_str(&run("--json", 0)).unwrap();
    assert_eq!(doc["help"], run("--help", 0).trim_end());
    let schema: Value = serde_json::from_str(&run("schema", 0)).unwrap();
    assert_eq!(schema["schema_version"], doc["schema_version"]);
}

#[test]
fn global_output_flags_apply_to_commands_and_parse_errors() {
    for input in ["--output json doctor list", "doctor list --output=json"] {
        assert_eq!(run(input, 0), run("doctor list --json", 0));
    }
    for input in [
        "doctor --help --json",
        "--json --version",
        "--output json --help",
    ] {
        let doc: Value = serde_json::from_str(&run(input, 0)).unwrap();
        assert_eq!(doc["schema_version"], 1);
    }
    let err: Value = serde_json::from_str(&run("bad --output json", 64)).unwrap();
    assert_eq!(err["error"]["kind"], "usage");
    let err: Value = serde_json::from_str(&run("--output json doctor --bad", 64)).unwrap();
    assert!(
        err["error"]["hint"]
            .as_str()
            .unwrap()
            .contains("os doctor --help")
    );
}

#[test]
fn package_is_explicit_and_never_executes_a_path_hit() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let dir = tempfile::tempdir().unwrap();
    let executable = dir.path().join("fixture-only");
    fs::write(&executable, "#!/bin/sh\necho ran > marker\n").unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    let run = |args: &[&str]| {
        let out = Command::new(env!("CARGO_BIN_EXE_os"))
            .args(args)
            .args(["--config", "none", "--json"])
            .current_dir(dir.path())
            .env("PATH", dir.path())
            .output()
            .unwrap();
        assert!(out.status.success());
        String::from_utf8(out.stdout).unwrap()
    };
    let doc: Value =
        serde_json::from_str(&run(&["doctor", "package", "fixture-only", "--details"])).unwrap();
    assert_eq!(
        doc["checks"][0]["data"]["executable"],
        executable.to_str().unwrap()
    );
    assert!(!run(&["doctor", "share", "package", "fixture-only"]).contains("fixture-only"));
    assert!(!dir.path().join("marker").exists());
}
