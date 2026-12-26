use super::{
    Stage, blocked,
    git::{Refs, Sandbox, Source},
};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    os::fd::AsFd,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub(super) struct Target {
    pub source: Source,
    pub links: [PathBuf; 2],
    pub nix: PathBuf,
    pub sudo: PathBuf,
    pub host: String,
}

impl Target {
    pub fn current() -> Result<Self> {
        let host = fs::read_to_string("/proc/sys/kernel/hostname")?
            .trim()
            .to_owned();
        ensure!(
            matches!(host.as_str(), "helix" | "zephyr" | "tau"),
            "host '{host}' has no NixOS configuration in this repository"
        );
        Ok(Self {
            source: Source("/etc/nixos".into()),
            links: [
                "/run/current-system".into(),
                "/nix/var/nix/profiles/system".into(),
            ],
            nix: "/run/current-system/sw/bin/nix".into(),
            sudo: "/run/wrappers/bin/sudo".into(),
            host,
        })
    }

    pub fn systems(&self) -> Result<[PathBuf; 2]> {
        Ok([self.links[0].canonicalize()?, self.links[1].canonicalize()?])
    }

    fn nix(&self, args: &[&str], path: &Path, quiet: bool) -> Result<String> {
        let out = Command::new(&self.nix)
            .args(args)
            .arg(path)
            .env(
                "PATH",
                option_env!("OS_GIT_PATH").unwrap_or("/run/current-system/sw/bin"),
            )
            .stderr(super::progress(quiet))
            .output()?;
        if !out.status.success() {
            let hint = match (quiet, args[0]) {
                (true, "build") => format!("nix build --no-link --no-update-lock-file '{}'", path.display()),
                (true, _) => "Run 'os upgrade source --cached' without --json or --quiet to see Nix diagnostics.".into(),
                _ => "See the Nix error above.".into(),
            };
            return blocked("nix_failed", format!("nix {} failed", args[0]), &hint);
        }
        let result = String::from_utf8(out.stdout)?.trim().to_owned();
        ensure!(
            result.starts_with("/nix/store/")
                && result[11..]
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"+._-".contains(&b))
                && result.len() > 43,
            "invalid Nix store path"
        );
        Ok(result)
    }

    pub fn prepare(
        &self,
        s: &Sandbox,
        tree: &str,
        stage: Stage,
        quiet_stderr: bool,
    ) -> Result<(String, Option<String>)> {
        let source = self.nix(
            &["store", "add", "--name", "source"],
            &s.export(tree, "source")?,
            quiet_stderr,
        )?;
        if stage == Stage::Source {
            return Ok((source, None));
        }
        let profile = s.root().join("profile");
        let attr = format!(
            "path:{source}#nixosConfigurations.{}.config.system.build.toplevel",
            self.host
        );
        let system = self.nix(
            &[
                "build",
                "--no-link",
                "--no-update-lock-file",
                "--print-out-paths",
                "--profile",
                profile.to_str().context("invalid TMPDIR")?,
            ],
            Path::new(&attr),
            quiet_stderr,
        )?;
        ensure!(
            system[11..]
                .get(32..)
                .is_some_and(|p| p.starts_with(&format!("-nixos-system-{}-", self.host))),
            "unexpected Nix build output path"
        );
        Ok((source, Some(system)))
    }

    pub fn verify_snapshot(&self, s: &Sandbox, original: &Snapshot) -> Result<()> {
        if self.source.refs(s)? != original.refs
            || s.snapshot(&self.source, &original.base_tree)? != original.local
            || self.systems()? != original.systems
        {
            return blocked(
                "snapshot_changed",
                "checkout or active system changed during operation",
                "Re-run the command against the updated state.",
            );
        }
        Ok(())
    }

    pub fn activate(&self, candidate: &str, quiet: bool) -> Result<()> {
        let status = Command::new(&self.sudo)
            .args(["-n", "nixos-rebuild", "switch", "--store-path", candidate])
            .env(
                "PATH",
                option_env!("OS_GIT_PATH").unwrap_or("/run/current-system/sw/bin"),
            )
            .stdin(Stdio::null())
            .stdout(if quiet {
                Stdio::null()
            } else {
                Stdio::from(std::io::stderr().as_fd().try_clone_to_owned()?)
            })
            .stderr(super::progress(quiet))
            .status()?;
        if !status.success() {
            return blocked(
                "activation_failed",
                "nixos-rebuild switch failed",
                "systemctl --failed",
            );
        }
        Ok(())
    }
}

pub(super) struct Snapshot {
    pub refs: Refs,
    pub base_tree: String,
    pub local: String,
    pub clean: bool,
    pub systems: [PathBuf; 2],
}
