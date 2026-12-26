use super::Row;
use crate::Status::Warn;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

pub fn tools(r: &mut Row) -> Result<()> {
    let p = r.policy.clone();
    let path = std::env::var_os("PATH").context("PATH missing")?;
    let lookup = |name: &str| {
        std::env::split_paths(&path)
            .filter(|d| d.is_absolute())
            .find_map(|dir| {
                fs::metadata(dir.join(name))
                    .ok()
                    .filter(|m| m.is_file() && m.mode() & 0o111 != 0)
            })
    };
    let mut names = vec![
        "bash",
        "git",
        "nix",
        "nixos-rebuild",
        "systemctl",
        "journalctl",
    ];
    let agents = ["pi", "pi-roam", "codex", "claude", "t3", "agy"];
    if p["upgrade"] == true {
        names.push("os");
    }
    if p["user"].is_string() {
        if !r.owner() {
            r.gap("different session user");
        } else {
            names.extend([
                "jq",
                "rg",
                "gh",
                "git-lfs",
                "make",
                "file",
                "unzip",
                "pdftotext",
                "ffmpeg",
                "qmd",
            ]);
            names.extend(agents);
            if p["desktop"] == true {
                names.extend([
                    "google-chrome-stable",
                    "hypruse",
                    "t3code-desktop",
                    "open-pi-roam-project",
                    "open-t3-project",
                ]);
                for name in ["gog", "wacli", "slacrawl"] {
                    r.data["optional"][name] = json!(lookup(name).is_some());
                }
            }
        }
    }
    let mut missing = Vec::new();
    for &name in &names {
        let found = lookup(name);
        if found.is_none() {
            missing.push(name);
        }
        if !agents.contains(&name) {
            continue;
        }
        let state = match (
            found,
            fs::metadata(Path::new("/etc/profiles/per-user/david/bin").join(name)),
        ) {
            (None, _) => "missing",
            (_, Err(e)) if e.kind() == std::io::ErrorKind::NotFound => "not_deployed",
            (_, Err(_)) => {
                r.gap("user profile");
                "unknown"
            }
            (Some(a), Ok(b)) if (a.dev(), a.ino()) != (b.dev(), b.ino()) => "shadowed",
            _ => "deployed",
        };
        r.data["agents"][name] = json!(state);
        if matches!(state, "shadowed" | "not_deployed") {
            r.issue(
                Warn,
                "profile",
                format!("{name} {state}"),
                format!("type -a {name}"),
            );
        }
    }
    r.data["expected"] = json!(names);
    r.data["missing"] = json!(missing);
    r.fact(format!(
        "{}/{} commands",
        names.len() - missing.len(),
        names.len()
    ));
    if !missing.is_empty() {
        r.issue(
            Warn,
            "missing",
            missing.join(", "),
            format!("type -a {}", missing.join(" ")),
        );
    }
    Ok(())
}

fn metadata(path: &Path, max: u64) -> Result<Vec<u8>> {
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    ensure!(file.metadata()?.is_file(), "disallowed file type");
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= max, "file too large");
    Ok(bytes)
}

fn plugin_name(v: &Value) -> Option<&str> {
    for key in ["version", "title", "description"] {
        if v[key].as_str()?.is_empty() {
            return None;
        }
    }
    let name = v["name"].as_str()?;
    (name.len() <= 128
        && name.split(['.', '-']).all(|word| {
            !word.is_empty()
                && word
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        }))
    .then_some(name)
}

pub(super) fn deployed_lock(r: &mut Row) {
    let lock = r.context.lock.get_or_init(|| {
        let bytes = metadata(Path::new("/etc/nixos/flake.lock"), 1 << 20)?;
        Ok(serde_json::from_slice::<Value>(&bytes)
            .ok()
            .map(|_| format!("{:x}", Sha256::digest(bytes))))
    });
    match lock {
        Ok(Some(hash)) => {
            let same = r.policy["lockSha256"] == *hash;
            r.data["lock_matches_deployment"] = json!(same);
            r.fact(if same {
                "deployed lock matches"
            } else {
                "local lock differs (allowed)"
            });
        }
        Ok(None) => r.issue(
            Warn,
            "lock",
            "invalid flake.lock",
            "git -C /etc/nixos diff HEAD -- flake.lock",
        ),
        Err(_) => r.gap("could not read flake.lock"),
    }
}

pub fn manifest(r: &mut Row) -> Result<()> {
    let p = r.policy.clone();
    ensure!(
        p["user"].is_string() && r.owner(),
        "requires david session and local policy"
    );
    let root = Path::new("/etc/nixos");
    let instructions = root
        .join("AGENTS.md")
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() > 0);
    r.data["instructions_present"] = json!(instructions);
    if !instructions {
        r.issue(
            Warn,
            "instructions",
            "AGENTS.md missing or invalid",
            "ls -l /etc/nixos/AGENTS.md",
        );
    }
    deployed_lock(r);
    let mut dir = root.to_owned();
    for part in ["modules", "agents", "pi-roam", "plugins"] {
        dir.push(part);
        if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            r.issue(
                Warn,
                "plugins",
                "missing plugin directories",
                "ls -l /etc/nixos/modules/agents/pi-roam/plugins",
            );
            return Ok(());
        }
    }
    let mut seen = BTreeSet::new();
    let mut problems = BTreeMap::new();
    let mut total = 0;
    for (i, item) in fs::read_dir(dir)?.enumerate() {
        if i >= 128 {
            r.gap("more than 128 plugin entries");
            break;
        }
        let entry = item?;
        if !entry.file_type()?.is_dir()
            || entry.file_name().to_string_lossy().starts_with('.')
            || entry.file_name() == "node_modules"
        {
            continue;
        }
        let file = entry.path().join("plugin.json");
        let code = entry.path().join("plugin.ts");
        if !file.try_exists()? && !code.try_exists()? {
            continue;
        }
        total += 1;
        let problem = if !code
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
        {
            "invalid_entrypoint"
        } else if let Some(plugin) = metadata(&file, 65536)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            && let Some(name) = plugin_name(&plugin)
        {
            if seen.insert(name.to_owned()) {
                continue;
            }
            "duplicate_name"
        } else {
            "invalid_manifest"
        };
        *problems.entry(problem).or_insert(0) += 1;
    }
    r.data["plugin_directories"] = json!(total);
    r.data["distinct_plugin_manifests"] = json!(seen.len());
    r.data["plugin_problems"] = json!(problems);
    r.fact(format!("{}/{total} valid plugins", seen.len()));
    if total == 0 || !problems.is_empty() {
        r.issue(
            Warn,
            "plugins",
            "incomplete Pi Roam plugin metadata",
            "ls -l /etc/nixos/modules/agents/pi-roam/plugins/*/",
        );
    }
    Ok(())
}

pub fn tailscale(r: &mut Row) -> Result<()> {
    let v: Value =
        serde_json::from_str(&r.query("tailscale", &["status", "--json", "--peers=false"])?)?;
    let state = v["BackendState"]
        .as_str()
        .filter(|s| {
            matches!(
                *s,
                "Running"
                    | "NeedsLogin"
                    | "NeedsMachineAuth"
                    | "InUseOtherUser"
                    | "Stopped"
                    | "Starting"
                    | "NoState"
            )
        })
        .context("Tailscale state")?;
    r.data["tailscale_state"] = json!(state);
    r.fact(format!("Tailscale {state}"));
    if state != "Running" {
        r.issue(
            Warn,
            "tailscale",
            state,
            "systemctl status tailscaled.service",
        );
        return Ok(());
    }
    let node = &v["Self"];
    if let Some(online) = node["Online"].as_bool() {
        r.data["tailscale_online"] = json!(online);
        if !online {
            r.issue(
                Warn,
                "offline",
                "Tailscale offline",
                "tailscale status --peers=false",
            );
        }
    } else {
        r.gap("Tailscale online state");
    }
    let mut expired = node["Expired"] == true;
    if let Some(date) = node["KeyExpiry"]
        .as_str()
        .filter(|s| !s.starts_with("0001-"))
    {
        let stamp =
            time::OffsetDateTime::parse(date, &time::format_description::well_known::Rfc3339)
                .context("Tailscale key expiry")?;
        let left = stamp.unix_timestamp() - time::OffsetDateTime::now_utc().unix_timestamp();
        expired |= left <= 0;
        r.data["tailscale_key_remaining_seconds"] = json!(left);
        if !expired && left < 14 * 86400 {
            r.issue(
                Warn,
                "expiring",
                "key expires in less than 14 days",
                "tailscale status --json --peers=false | jq .Self.KeyExpiry",
            );
        }
    }
    r.data["tailscale_key_expired"] = json!(expired);
    if expired {
        r.issue(
            Warn,
            "expired",
            "Tailscale key expired",
            "tailscale status --peers=false",
        );
    }
    Ok(())
}
