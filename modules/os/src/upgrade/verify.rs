use super::Target;
use crate::{
    Status,
    doctor::{boot_files, generation, label, query},
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, fmt::Write, path::Path, time::Duration};

pub struct Report {
    pub status: Status,
    pub active: bool,
    pub text: String,
    pub data: Value,
}

type Units = BTreeSet<String>;

fn failed(scope: &str) -> Option<Units> {
    let output = query(
        "systemctl",
        &[scope, "--failed", "--plain", "--no-legend", "--no-pager"],
    )
    .ok()?;
    output
        .lines()
        .filter(|l| !l.is_empty())
        .map(|l| l.split_whitespace().next().map(str::to_owned))
        .collect()
}

const SCOPES: [&str; 2] = ["--system", "--user"];

pub struct Baseline {
    generation: Option<u64>,
    failures: [Option<Units>; 2],
}

fn number(n: Option<u64>) -> String {
    n.map_or_else(|| "?".into(), |n| n.to_string())
}

impl Baseline {
    pub fn capture(target: &Target) -> Self {
        Self {
            generation: generation(&target.links[1]),
            failures: SCOPES.map(failed),
        }
    }

    pub fn verify(
        self,
        target: &Target,
        old: &Path,
        candidate: &str,
        timings: Option<[Duration; 3]>,
    ) -> Report {
        let expected = Path::new(candidate);
        let matches = target
            .systems()
            .ok()
            .map(|paths| paths.iter().all(|p| p == expected));
        let active = matches == Some(true);
        let state = match matches {
            Some(true) => "active",
            Some(false) => "activation mismatch",
            None => "activation unverified",
        };
        let current = generation(&target.links[1]);
        let mut text = format!(
            "{} · generation {} → {} · {state}\n",
            target.host,
            number(self.generation),
            number(current)
        );
        let mut data = json!({"matches_candidate": matches, "previous_generation":self.generation, "generation":current});
        if !active {
            text.push_str("  -> readlink -f /run/current-system /nix/var/nix/profiles/system\n");
            return Report {
                status: if matches.is_some() {
                    Status::Fail
                } else {
                    Status::Gap
                },
                active,
                text,
                data,
            };
        }

        let mut gap = current.is_none();
        if gap {
            text.push_str("  Generation unknown → readlink /nix/var/nix/profiles/system\n");
        }
        let mut warning = false;
        let mut complete = true;
        for (scope, before) in SCOPES.into_iter().zip(self.failures) {
            let key = scope.trim_start_matches('-');
            let Some((before, after)) = before.zip(failed(scope)) else {
                complete = false;
                data["new_failed_units"][key] = Value::Null;
                writeln!(
                    text,
                    "  {key} units unverified → systemctl {scope} --failed"
                )
                .unwrap();
                continue;
            };
            let new = new_failures(&before, &after);
            data["new_failed_units"][key] = json!(new);
            if !new.is_empty() {
                warning = true;
                if let [name] = new.as_slice()
                    && *name != "other-unit"
                {
                    writeln!(
                        text,
                        "  New {key} failure → systemctl {scope} status -- {name}"
                    )
                    .unwrap();
                } else {
                    writeln!(
                        text,
                        "  {} new {key} failures → systemctl {scope} --failed",
                        new.len()
                    )
                    .unwrap();
                }
            }
        }
        if complete && !warning {
            text.push_str("  No new failed units\n");
        }
        gap |= !complete;

        let changes = reboot_changes(Path::new("/run/booted-system"), expected);
        data["changed_boot_files"] = json!(changes);
        match changes {
            None => {
                gap = true;
                text.push_str("  Reboot unknown → ls -l /run/{booted,current}-system/{kernel,kernel-modules,initrd}\n");
            }
            Some(v) if v.is_empty() => text.push_str("  Boot files unchanged\n"),
            Some(v) => writeln!(text, "  Reboot to load {}", v.join(", ")).unwrap(),
        }

        let restart = stale_commands(old, expected);
        super::format_path_preview(&mut text, "Restart", &restart);
        data["restart"] = json!(restart);
        if let Some([prepare, build, switch]) = timings {
            data["timings_ms"] = json!({"prepare":prepare.as_millis(), "build":build.as_millis(), "switch":switch.as_millis()});
            writeln!(
                text,
                "  Prepare {prepare:.1?} · build {build:.1?} · switch {switch:.1?}"
            )
            .unwrap();
        }
        let previous = old.to_string_lossy();
        if let Ok(diff) = query("nix", &["store", "diff-closures", &previous, candidate]) {
            let changes = package_changes(&diff);
            data["closure_changes"] = json!(changes.len());
            writeln!(text, "  Closure changes · {}", changes.len()).unwrap();
            if timings.is_some() {
                data["packages"] = super::bounded_paths_json(&changes);
                for change in changes.iter().take(12) {
                    writeln!(text, "    {change}").unwrap();
                }
                if changes.len() > 12 {
                    writeln!(
                        text,
                        "    +{} more → nix store diff-closures {previous} /run/current-system",
                        changes.len() - 12
                    )
                    .unwrap();
                }
            }
        } else {
            data["closure_changes"] = Value::Null;
            writeln!(text, "  Closure diff unavailable → nix store diff-closures {previous} /run/current-system").unwrap();
        }
        let status = if warning {
            Status::Warn
        } else if gap {
            Status::Gap
        } else {
            Status::Ok
        };
        Report {
            status,
            active,
            text,
            data,
        }
    }
}

// Only suggest restarting a command if a live executable exactly matches its
// old profile entry and the new profile resolves that name to another file.
fn stale_commands(old: &Path, new: &Path) -> Vec<String> {
    if old == new {
        return Vec::new();
    }
    crate::doctor::running_executables(false)
        .unwrap_or_default()
        .iter()
        .filter_map(|exe| changed_command(old, new, exe))
        .collect()
}

fn changed_command(old: &Path, new: &Path, exe: &Path) -> Option<String> {
    let name = exe.file_name()?.to_str()?;
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"-._+".contains(&b))
    {
        return None;
    }
    for dir in ["etc/profiles/per-user/david/bin", "sw/bin"] {
        let entry = Path::new(dir).join(name);
        if old.join(&entry).canonicalize().is_ok_and(|p| p == exe)
            && new.join(&entry).canonicalize().is_ok_and(|p| p != exe)
        {
            return Some(name.to_string());
        }
    }
    None
}

fn new_failures<'a>(before: &'a Units, after: &'a Units) -> Vec<&'a str> {
    after.difference(before).map(|name| label(name)).collect()
}

fn reboot_changes(boot: &Path, system: &Path) -> Option<Vec<&'static str>> {
    let mut changes = Vec::new();
    for (name, changed) in boot_files(boot, system) {
        if changed.ok()? {
            changes.push(name);
        }
    }
    Some(changes)
}

// Nix appends a colored size column. Keep only the package and version change.
fn package_changes(diff: &str) -> Vec<String> {
    diff.lines()
        .map(|s| s.split(',').next().unwrap_or_default())
        .filter(|s| s.contains('→'))
        .map(|s| super::git::display(s.as_bytes()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn ignore_existing_failures_and_hide_private_names() {
        let before = Units::from(["old.service".into()]);
        let after = Units::from([
            "old.service".into(),
            "new.service".into(),
            "app-private.service".into(),
        ]);
        assert_eq!(new_failures(&before, &after), ["other-unit", "new.service"]);
    }

    #[test]
    fn reboot_depends_on_boot_files_not_generation() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let old = dir.path().join("old");
        let new = dir.path().join("new");
        fs::create_dir(&old)?;
        fs::create_dir(&new)?;
        assert_eq!(reboot_changes(&old, &new), None);
        for name in ["kernel", "kernel-modules", "initrd"] {
            fs::write(old.join(name), "")?;
            symlink(old.join(name), new.join(name))?;
        }
        assert_eq!(reboot_changes(&old, &new), Some(vec![]));
        fs::remove_file(new.join("initrd"))?;
        fs::write(new.join("initrd"), "")?;
        assert_eq!(reboot_changes(&old, &new), Some(vec!["initrd"]));
        Ok(())
    }

    #[test]
    fn restart_requires_an_exact_old_profile_match() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let old = dir.path().join("old");
        let new = dir.path().join("new");
        for root in [&old, &new] {
            fs::create_dir_all(root.join("sw/bin"))?;
            fs::write(root.join("sw/bin/editor"), "")?;
        }
        let exe = old.join("sw/bin/editor").canonicalize()?;
        assert_eq!(changed_command(&old, &new, &exe).as_deref(), Some("editor"));
        assert_eq!(changed_command(&old, &old, &exe), None);
        assert_eq!(
            changed_command(&old, &new, Path::new("/other/editor")),
            None
        );
        Ok(())
    }

    #[test]
    fn only_version_changes() {
        let diff = "git: 1 → 2, \x1b[31m5 MiB\nfoo: +4 MiB\nbar: ∅ → 2";
        assert_eq!(super::package_changes(diff), ["git: 1 → 2", "bar: ∅ → 2"]);
    }
}
