use super::Row;
use crate::Status::Warn;
use anyhow::{Context, Result};
use serde_json::json;
use std::{
    collections::BTreeSet,
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

const NIX_OUTPUT_SUFFIXES: &[&str] = &["-bin", "-out", "-dev", "-lib", "-man"];

pub(super) fn valid_package_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('-')
        && name != "."
        && name != ".."
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+@:-".contains(&b))
}

fn parse_drv_name(name: &str) -> (String, Option<String>) {
    let bytes = name.as_bytes();
    for i in 0..bytes.len().saturating_sub(1) {
        if bytes[i] == b'-' && bytes[i + 1].is_ascii_digit() {
            let pname = name[..i].to_owned();
            let mut version = &name[i + 1..];
            for suffix in NIX_OUTPUT_SUFFIXES {
                if let Some(stripped) = version.strip_suffix(suffix)
                    && !stripped.is_empty()
                {
                    version = stripped;
                    break;
                }
            }
            return (pname, Some(version.to_owned()));
        }
    }
    (name.to_owned(), None)
}

fn store(path: &Path) -> Option<(&str, &str)> {
    let path = path.to_str()?;
    let entry = path.strip_prefix("/nix/store/")?.split('/').next()?;
    let (hash, name) = entry.split_once('-')?;
    if hash.len() != 32
        || !hash
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        || !valid_package_name(name)
    {
        return None;
    }
    Some((&path[.."/nix/store/".len() + entry.len()], name))
}

fn executable(dir: &Path, name: &str) -> Option<PathBuf> {
    let path = dir.join(name);
    let meta = path.metadata().ok()?;
    (meta.is_file() && meta.mode() & 0o111 != 0).then(|| path.canonicalize().ok())?
}

fn running_executables(inspect_t3: bool) -> std::io::Result<BTreeSet<PathBuf>> {
    let uid = unsafe { libc::getuid() };
    Ok(fs::read_dir("/proc")?
        .flatten()
        .filter_map(|entry| {
            let pid = entry.file_name().to_str()?.parse::<u32>().ok()?;
            if pid == std::process::id() || entry.metadata().ok()?.uid() != uid {
                return None;
            }
            let exe = fs::read_link(entry.path().join("exe")).ok()?;
            if inspect_t3 && matches!(exe.file_name()?.to_str()?, "electron" | "node" | "bun") {
                use std::io::Read;
                let mut buf = [0; 2048];
                if let Ok(n) = fs::File::open(entry.path().join("cmdline"))
                    .and_then(|mut file| file.read(&mut buf))
                    && let Some(app) = t3_entrypoint(&buf[..n])
                {
                    return Some(app);
                }
            }
            Some(exe)
        })
        .collect())
}

// Electron runs the packaged entry point via a shared interpreter. Retain
// only its Nix store root, never flags, user paths or other arguments.
fn t3_entrypoint(cmdline: &[u8]) -> Option<PathBuf> {
    // The desktop server can prepend --require and its compile-cache module.
    cmdline.split(|b| *b == 0).skip(1).take(3).find_map(|arg| {
        let path = Path::new(std::str::from_utf8(arg).ok()?);
        let (root, output) = store(path)?;
        let entry = path.strip_prefix(root).ok()?.to_str()?;
        (output.starts_with("t3code-nightly-unwrapped-")
            && matches!(
                entry,
                "libexec/t3code" | "libexec/t3code/apps/server/dist/bin.mjs"
            ))
        .then(|| PathBuf::from(root))
    })
}

// Map only known entry points. Helpers such as chrome_crashpad_handler share
// a store output with the application and must not count as running it.
fn runtime_name(exe: &Path) -> Option<&str> {
    let file = exe.file_name()?.to_str()?;
    let name = file
        .strip_prefix('.')
        .and_then(|s| s.trim_end_matches('_').strip_suffix("-wrapped"))
        .unwrap_or(file);
    let name = match name {
        "chrome" if exe.ends_with("share/google/chrome/chrome") => "google-chrome-stable",
        "ChatGPT" if exe.parent()?.ends_with("lib/chatgpt") => "chatgpt",
        _ if exe.parent()? == Path::new("/nix/store")
            && store(exe)?.1.starts_with("t3code-nightly-unwrapped-") =>
        {
            "t3"
        }
        _ => name,
    };
    valid_package_name(name).then_some(name)
}

// Match the Nix output, not merely a process name. Interpreters and wrappers
// can hide the real application, so an absent match is inconclusive.
fn running_version(exe: &Path, package: &str, name: &str) -> Option<String> {
    let (_, output) = store(exe)?;
    let (pname, version) = parse_drv_name(output);
    let unwrapped = pname.strip_suffix("-unwrapped") == Some(package);
    if (pname == package || unwrapped) && runtime_name(exe)? == name {
        version
    } else {
        None
    }
}

// Check the exact old store output before suggesting a restart. Separate
// unwrapped outputs are identifiable by the immutable launcher's reference
// or its adjacent symlink. Never run or source a wrapper to inspect it.
fn launches(launcher: &Path, exe: &Path) -> bool {
    if launcher == exe {
        return true;
    }
    let (Some((root, output)), Some((runtime, inner))) = (store(launcher), store(exe)) else {
        return false;
    };
    if root == runtime {
        return true;
    }
    if !inner.contains("-unwrapped-") {
        return false;
    }
    let (package, _) = parse_drv_name(output);
    if !inner.starts_with(&format!("{package}-unwrapped-")) {
        return false;
    }
    let Some(name) = launcher.file_name().and_then(|f| f.to_str()) else {
        return false;
    };
    if launcher
        .with_file_name(format!(".{name}-wrapped"))
        .canonicalize()
        .is_ok_and(|p| p.starts_with(runtime))
    {
        return true;
    }
    let needle = format!("{runtime}/");
    launcher
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 65536)
        && fs::read(launcher)
            .is_ok_and(|data| data.windows(needle.len()).any(|s| s == needle.as_bytes()))
}

pub(crate) fn stale_commands(old: &Path, new: &Path) -> Vec<String> {
    if old == new {
        return Vec::new();
    }
    let commands: BTreeSet<_> = running_executables(true)
        .unwrap_or_default()
        .iter()
        .filter_map(|exe| changed_command(old, new, exe))
        .collect();
    commands.into_iter().collect()
}

fn changed_command(old: &Path, new: &Path, exe: &Path) -> Option<String> {
    let name = runtime_name(exe)?;
    for dir in ["etc/profiles/per-user/david/bin", "sw/bin"] {
        let entry = Path::new(dir).join(name);
        if old
            .join(&entry)
            .canonicalize()
            .is_ok_and(|p| launches(&p, exe))
            && new
                .join(&entry)
                .canonicalize()
                .is_ok_and(|p| !launches(&p, exe))
        {
            return Some(name.to_string());
        }
    }
    None
}

pub(super) fn package(r: &mut Row) -> Result<()> {
    let name = match r.package.as_str() {
        "gogcli" => "gog",
        "t3code" | "t3code-nightly" => "t3",
        "claude-code" => "claude",
        "antigravity-cli" => "agy",
        "google-chrome" => "google-chrome-stable",
        other => other,
    }
    .to_owned();
    let inspect = format!("type -a {name}");
    let path = std::env::var_os("PATH").context("PATH missing")?;
    let found = std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| executable(&dir, &name));
    let deployed = [
        "/run/wrappers/bin",
        "/etc/profiles/per-user/david/bin",
        "/run/current-system/sw/bin",
    ]
    .into_iter()
    .find_map(|dir| executable(Path::new(dir), &name));
    r.data = json!({"name":name, "executable":found.as_deref().map(Path::to_string_lossy),
        "deployed":deployed.as_deref().map(Path::to_string_lossy), "inspect":inspect});
    if found.is_none() {
        r.issue(
            Warn,
            "missing",
            format!("{name} missing from PATH"),
            &inspect,
        );
    } else if deployed.is_some() && deployed != found {
        r.issue(
            Warn,
            "shadowed",
            format!("PATH shadows the deployed {name}"),
            &inspect,
        );
    }
    let Some(path) = deployed.as_ref().or(found.as_ref()) else {
        return Ok(());
    };
    let Some((root, output)) = store(path) else {
        r.fact(format!("{name} · outside the Nix store → {inspect}"));
        return Ok(());
    };
    let (package, version) = parse_drv_name(output);
    r.data["version"] = json!(version);
    r.fact(format!(
        "{} {output}",
        if deployed.is_some() {
            "deployed"
        } else {
            "PATH"
        }
    ));
    if let Some(input) = r.policy["packageInputs"][root]
        .as_str()
        .filter(|s| valid_package_name(s))
    {
        let rev = r.policy["inputRevs"][input]
            .as_str()
            .filter(|s| s.bytes().all(|b| b.is_ascii_hexdigit()));
        r.data["input"] = json!(input);
        r.data["revision"] = json!(rev);
        r.fact(match rev {
            Some(rev) => format!("{input}@{}", &rev[..rev.len().min(10)]),
            None => input.to_owned(),
        });
    } else {
        r.fact("source unknown");
    }
    let versions: BTreeSet<_> = running_executables(package == "t3code-nightly")
        .context("cannot read /proc")?
        .iter()
        .filter_map(|exe| running_version(exe, &package, &name))
        .collect();
    r.data["running_versions"] = json!(versions);
    if versions.is_empty() {
        r.fact("runtime unknown");
    } else {
        r.fact(format!(
            "running {}",
            versions.iter().cloned().collect::<Vec<_>>().join(", ")
        ));
        if deployed == found && version.is_some_and(|v| versions.iter().any(|other| other != &v)) {
            r.issue(
                Warn,
                "version",
                "running version differs · check before restarting",
                match name.as_str() {
                    "t3" => "ps -C electron,node,bun -o pid,comm,etime".into(),
                    "google-chrome-stable" => "ps -C chrome -o pid,comm,etime".into(),
                    "chatgpt" => "ps -C .ChatGPT-wrapped -o pid,comm,etime".into(),
                    _ => format!("ps -C {name},.{name}-wrapped -o pid,comm,etime"),
                },
            );
        }
    }
    if !r.details && r.issues.is_empty() {
        r.fact(format!("→ {inspect}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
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
    fn recognize_wrapped_apps_without_matching_helpers() {
        let root = Path::new("/nix/store/00000000000000000000000000000000-google-chrome-159.1");
        let chrome = root.join("share/google/chrome/chrome");
        let version = |exe| running_version(exe, "google-chrome", "google-chrome-stable");
        assert_eq!(version(&chrome).as_deref(), Some("159.1"));
        assert!(version(&chrome.with_file_name("chrome_crashpad_handler")).is_none());
        assert!(launches(&root.join("bin/google-chrome-stable"), &chrome));
        assert!(!launches(
            Path::new(
                "/nix/store/11111111111111111111111111111111-google-chrome-159.1/bin/google-chrome-stable"
            ),
            &chrome
        ));
        let chat = Path::new(
            "/nix/store/00000000000000000000000000000000-chatgpt-unwrapped-26.1/lib/chatgpt/.ChatGPT-wrapped",
        );
        assert_eq!(
            running_version(chat, "chatgpt", "chatgpt").as_deref(),
            Some("26.1")
        );
        assert!(running_version(chat, "other", "chatgpt").is_none());
    }
    #[test]
    fn only_a_matching_executable_reports_a_version() {
        let dir = Path::new("/nix/store/00000000000000000000000000000000-hex-bin-3.9.1/bin");
        let version = |exe: &str| running_version(&dir.join(exe), "hex-bin", "hex");
        assert_eq!(version(".hex-wrapped").as_deref(), Some("3.9.1"));
        assert_eq!(version("helper"), None);
        assert!(store(Path::new("/usr/bin/hex")).is_none());
    }
    #[test]
    fn electron_entrypoint_only_keeps_the_package_root() {
        let root = "/nix/store/00000000000000000000000000000000-t3code-nightly-unwrapped-1.2";
        let args = format!("electron\0--flag\0{root}/libexec/t3code\0private");
        let exe = t3_entrypoint(args.as_bytes()).unwrap();
        assert_eq!(exe, Path::new(root));
        assert_eq!(
            running_version(&exe, "t3code-nightly", "t3").as_deref(),
            Some("1.2")
        );
        assert_eq!(t3_entrypoint(b"electron\0/tmp/other-app"), None);
        let server = format!(
            "electron\0--require\0{root}/libexec/t3code/apps/desktop/dist-electron/compileCache.cjs\0{root}/libexec/t3code/apps/server/dist/bin.mjs"
        );
        assert_eq!(t3_entrypoint(server.as_bytes()), Some(exe));
        let other = format!("node\0{root}/libexec/t3code/other.mjs");
        assert_eq!(t3_entrypoint(other.as_bytes()), None);
    }

    #[test]
    fn package_names_are_safe_in_native_hints() {
        for name in ["", "-flag", "../bin", "a;b", "a b", "$(id)"] {
            assert!(!valid_package_name(name));
        }
        for name in ["t3code-desktop", "g++", "python3.13"] {
            assert!(valid_package_name(name));
        }
    }
}
