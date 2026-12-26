use super::blocked;
use anyhow::{Context, Result, ensure};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use tempfile::TempDir;

const GIT: &str = match option_env!("OS_GIT") {
    Some(g) => g,
    None => "/run/current-system/sw/bin/git",
};

const LIVE: [&str; 4] = [
    "modules/agents/pi-roam/plugins",
    ".github",
    "README.md",
    "AGENTS.md",
];

// Git's exclude pathspecs cannot re-include a file under an excluded directory.
// Select complementary sets from the local index and the base tree by raw pathname.
fn snapshot_entries(data: &[u8], from_base: bool) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(data.len());
    for record in records(data) {
        let path = record
            .splitn(2, |&b| b == b'\t')
            .nth(1)
            .context("invalid Git index entry")?;
        // The standalone browser skill embeds this file at build time.
        let live = path != b"modules/agents/pi-roam/plugins/browser/driver/browser.mjs"
            && LIVE.iter().any(|prefix| {
                matches!(path.strip_prefix(prefix.as_bytes()), Some([] | [b'/', ..]))
            });
        if live == from_base {
            out.extend_from_slice(record);
            out.push(0);
        }
    }
    Ok(out)
}

/// A new index and object database for each plan. No Git transport or global settings.
pub(super) struct Sandbox {
    dir: TempDir,
}

fn command(path: &Path, tmp: &Path) -> Command {
    let mut c = Command::new(GIT);
    c.env_clear()
        .env(
            "PATH",
            option_env!("OS_GIT_PATH").unwrap_or("/run/current-system/sw/bin"),
        )
        .env("HOME", tmp)
        .env("TMPDIR", tmp)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_TERMINAL_PROMPT", "0")
        .current_dir(path)
        .args([
            "--no-optional-locks",
            "--no-pager",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "maintenance.auto=false",
            "-c",
            "gc.auto=0",
        ]);
    c
}

fn checked(output: Output, op: &str) -> Result<Vec<u8>> {
    ensure!(
        output.status.success(),
        "Git ({op}) could not read or prepare data. Check permissions, index, and refs."
    );
    Ok(output.stdout)
}

fn line(data: Vec<u8>) -> Result<String> {
    Ok(String::from_utf8(data)?.trim_end().into())
}

pub(super) fn records(data: &[u8]) -> impl Iterator<Item = &[u8]> {
    data.split(|b| *b == 0).filter(|v| !v.is_empty())
}

pub(super) fn display(data: &[u8]) -> String {
    String::from_utf8_lossy(data)
        .chars()
        .take(140)
        .flat_map(char::escape_debug)
        .collect()
}

impl Sandbox {
    pub fn new() -> Result<Self> {
        let dir = tempfile::Builder::new().prefix("plan-").tempdir()?;
        let init = command(dir.path(), dir.path())
            .args([
                "init",
                "--quiet",
                "--template=",
                "--initial-branch=main",
                ".",
            ])
            .output()?;
        checked(init, "temp init")?;
        Ok(Self { dir })
    }

    pub fn root(&self) -> &Path {
        self.dir.path()
    }

    fn cmd(&self) -> Command {
        let mut c = command(self.dir.path(), self.dir.path());
        c.env("GIT_DIR", self.dir.path().join(".git"));
        c
    }

    pub fn bytes(&self, args: &[&str]) -> Result<Vec<u8>> {
        checked(self.cmd().args(args).output()?, args[0])
    }

    pub fn git(&self, args: &[&str]) -> Result<String> {
        line(self.bytes(args)?)
    }

    fn feed(&self, args: &[&str], data: &[u8]) -> Result<String> {
        let mut child = self
            .cmd()
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let sent = child.stdin.take().context("Git stdin")?.write_all(data);
        let output = child.wait_with_output()?;
        sent?;
        line(checked(output, args[0])?)
    }

    pub fn set_file(&self, name: &str, data: &[u8]) -> Result<()> {
        let oid = self.feed(&["hash-object", "-w", "--stdin"], data)?;
        self.git(&["update-index", "--add", "--cacheinfo", "100644", &oid, name])?;
        Ok(())
    }

    pub fn merge(&self, base: &str, remote: &str, local: &str) -> Result<String> {
        let out = self
            .cmd()
            .args([
                "merge-tree",
                "--write-tree",
                "--name-only",
                "--no-messages",
                "-z",
                &format!("--merge-base={base}"),
                remote,
                local,
            ])
            .output()?;
        let mut fields = records(&out.stdout);
        let tree = fields.next();
        if out.status.code() == Some(1) {
            let paths = fields.take(5).map(display).collect::<Vec<_>>().join(", ");
            return blocked(
                "merge_conflict",
                format!("conflict in {paths}"),
                "git -C /etc/nixos diff origin/main",
            );
        }
        ensure!(
            out.status.success(),
            "merge-tree failed · check Git and available objects"
        );
        Ok(std::str::from_utf8(tree.context("Git returned no tree")?)?.into())
    }

    // Never use alternates or hard links here. Git may refresh mtimes in a
    // borrowed object database even for an apparently private write-tree.
    pub fn import_trees(&self, source: &Source, base: &str, remote: &str) -> Result<()> {
        let mut pack = command(&source.0, self.dir.path())
            .args([
                "pack-objects",
                "--stdout",
                "--revs",
                "--indexed-objects",
                "--window=0",
                "--quiet",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let sent = writeln!(
            pack.stdin.take().context("pack-objects stdin")?,
            "{base}\n{remote}"
        );
        let stream = pack.stdout.take().context("pack-objects stdout")?;
        let result = self
            .cmd()
            .args(["index-pack", "--stdin"])
            .stdin(stream)
            .output();
        let status = pack.wait()?;
        sent?;
        ensure!(
            status.success(),
            "could not copy Git trees into temporary workspace"
        );
        checked(result?, "temp index-pack")?;
        Ok(())
    }

    pub fn snapshot(&self, source: &Source, base: &str) -> Result<String> {
        // Index determines membership (including intent-to-add). Re-read bytes and
        // modes from disk. Live-only paths stay at base so origin wins there.
        self.git(&["read-tree", "--empty"])?;
        let index = snapshot_entries(&source.read(self, &["ls-files", "-sz"])?, false)?;
        if records(&index).any(|s| s.starts_with(b"160000 ")) {
            return blocked(
                "submodules_unsupported",
                "submodules are not supported",
                "Remove gitlink/submodule entries before running os upgrade.",
            );
        }
        if !index.is_empty() {
            self.feed(&["update-index", "-z", "--index-info"], &index)?;
            let added = self
                .cmd()
                .env("GIT_WORK_TREE", &source.0)
                .args(["add", "-u", "--", ":/"])
                .output()?;
            checked(added, "temp snapshot")?;
        }
        let mut live = vec!["ls-tree", "-rz", base, "--"];
        live.extend(LIVE);
        let live = snapshot_entries(&self.bytes(&live)?, true)?;
        if !live.is_empty() {
            self.feed(&["update-index", "-z", "--index-info"], &live)?;
        }
        self.git(&["write-tree"])
    }

    pub fn diff(&self, from: &str, to: &str) -> Result<Vec<String>> {
        let bytes = self.bytes(&[
            "diff-tree",
            "--no-commit-id",
            "-r",
            "--name-only",
            "-z",
            from,
            to,
        ])?;
        Ok(records(&bytes).map(display).collect())
    }

    pub fn export(&self, tree: &str, name: &str) -> Result<PathBuf> {
        let target = self.root().join(name);
        self.git(&["read-tree", tree])?;
        self.git(&[
            "checkout-index",
            "-a",
            &format!("--prefix={}/", target.display()),
        ])?;
        ensure!(
            target.join("flake.lock").symlink_metadata()?.is_file(),
            "flake.lock missing or unsafe"
        );
        Ok(target)
    }
}

pub(super) struct Source(pub PathBuf);

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Refs {
    pub head: String,
    pub remote: String,
    pub base: String,
}

impl Source {
    // The only Git mutations are fetch and fast_forward.
    fn read(&self, sandbox: &Sandbox, args: &[&str]) -> Result<Vec<u8>> {
        ensure!(
            matches!(
                args[0],
                "ls-files" | "rev-parse" | "status" | "merge-base" | "rev-list"
            ),
            "disallowed read operation"
        );
        checked(
            command(&self.0, sandbox.dir.path()).args(args).output()?,
            args[0],
        )
    }

    pub fn text(&self, s: &Sandbox, args: &[&str]) -> Result<String> {
        line(self.read(s, args)?)
    }

    fn preflight(&self, s: &Sandbox) -> Result<()> {
        let branch = self.text(s, &["rev-parse", "--abbrev-ref", "HEAD"])?;
        if branch != "main" {
            return blocked(
                "wrong_branch",
                format!("branch 'main' is required (currently '{branch}')"),
                "Switch /etc/nixos to 'main' and check your local work.",
            );
        }
        let dir = PathBuf::from(self.text(s, &["rev-parse", "--absolute-git-dir"])?);
        for marker in [
            "index.lock",
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
            "sequencer",
            "BISECT_START",
        ] {
            if dir.join(marker).try_exists()? {
                return blocked(
                    "git_in_progress",
                    format!("Git operation in progress ({marker})"),
                    "Finish or abort the active Git operation and inspect 'git status'.",
                );
            }
        }
        if !self.read(s, &["ls-files", "-uz"])?.is_empty() {
            return blocked(
                "index_conflict",
                "Git index has unmerged conflicts",
                "Inspect 'git ls-files -u' and resolve conflicts first.",
            );
        }
        if records(&self.read(s, &["ls-files", "-vz"])?).any(|s| matches!(s[0], b'S' | b's')) {
            return blocked(
                "skip_worktree",
                "skip-worktree entries found; a full checkout is required",
                "Clear skip-worktree bits before running os upgrade.",
            );
        }
        Ok(())
    }

    pub fn refs(&self, s: &Sandbox) -> Result<Refs> {
        self.preflight(s)?;
        let head = self.text(s, &["rev-parse", "--verify", "HEAD^{commit}"])?;
        let remote = self
            .text(
                s,
                &["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"],
            )
            .context("could not read cached origin/main · check 'git branch -r'")?;
        let base = self
            .text(s, &["merge-base", "--all", &head, &remote])
            .context("could not determine common base with origin/main")?;
        if base.lines().count() != 1 {
            return blocked(
                "multiple_merge_bases",
                "multiple common merge bases found with origin/main",
                "git -C /etc/nixos log --oneline --graph main...origin/main",
            );
        }
        Ok(Refs { head, remote, base })
    }

    pub fn untracked(&self, s: &Sandbox) -> Result<usize> {
        Ok(records(&self.read(s, &["ls-files", "-zo", "--exclude-standard"])?).count())
    }

    pub fn fetch(&self, s: &Sandbox, quiet: bool) -> Result<()> {
        self.preflight(s)?;
        let mut git = command(&self.0, s.root());
        git.env(
            "GIT_ALLOW_PROTOCOL",
            if cfg!(test) { "file" } else { "ssh:https" },
        )
        .env(
            "GIT_SSH_COMMAND",
            "ssh -o BatchMode=yes -o ConnectTimeout=15",
        );
        for name in [
            "HOME",
            "SSH_AUTH_SOCK",
            "SSL_CERT_FILE",
            "NIX_SSL_CERT_FILE",
        ] {
            if let Some(value) = std::env::var_os(name) {
                git.env(name, value);
            }
        }
        let mut cmd =
            Command::new(option_env!("OS_TIMEOUT").unwrap_or("/run/current-system/sw/bin/timeout"));
        cmd.env_clear()
            .envs(git.get_envs().filter_map(|(k, v)| Some((k, v?))))
            .current_dir(&self.0)
            .args(["120", GIT])
            .args(git.get_args())
            .args([
                "fetch",
                "--no-all",
                "--no-tags",
                "--no-prune",
                "--no-prune-tags",
                "--no-recurse-submodules",
                "--no-auto-maintenance",
                "--no-write-fetch-head",
                "--refmap=",
                "origin",
                "refs/heads/main:refs/remotes/origin/main",
            ]);
        let status = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(super::progress(quiet))
            .status()?;
        if !status.success() {
            return blocked(
                "fetch_failed",
                "could not refresh origin/main",
                "git -C /etc/nixos ls-remote origin refs/heads/main",
            );
        }
        Ok(())
    }

    pub fn clean(&self, s: &Sandbox) -> Result<bool> {
        Ok(
            !records(&self.read(s, &["ls-files", "-vz"])?).any(|p| p[0].is_ascii_lowercase())
                && self
                    .read(s, &["status", "--porcelain=v1", "--untracked-files=normal"])?
                    .is_empty(),
        )
    }

    pub fn fast_forward(&self, s: &Sandbox, refs: &Refs, quiet: bool) -> Result<bool> {
        if refs.base == refs.head && refs.head != refs.remote && self.clean(s)? {
            let status = command(&self.0, s.root())
                .args([
                    "merge",
                    "--ff-only",
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    "--no-stat",
                    &refs.remote,
                ])
                .stdout(Stdio::null())
                .stderr(super::progress(quiet))
                .status()?;
            if status.success() {
                return Ok(true);
            }
            if !quiet {
                eprintln!("os upgrade: could not fast-forward main.");
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    #[test]
    fn snapshot_uses_index_membership_and_working_bytes_without_touching_source() -> Result<()> {
        let work = Sandbox::new()?;
        let root = work.dir.path();
        let plugin = "modules/agents/pi-roam/plugins/live";
        let driver = "modules/agents/pi-roam/plugins/browser/driver/browser.mjs";
        fs::create_dir_all(root.join(driver).parent().unwrap())?;
        for file in [
            "config",
            "removed",
            "deleted",
            "tool",
            plugin,
            driver,
            "README.md",
        ] {
            fs::write(root.join(file), "base")?;
        }
        work.git(&["add", "-A"])?;
        let base = work.git(&["write-tree"])?;
        fs::write(root.join("config"), "staged")?;
        work.git(&["add", "config"])?;
        fs::write(root.join("config"), "disk")?;
        fs::write(root.join("untracked"), "private")?;
        fs::write(root.join("new\nfile"), "intent")?;
        symlink("config", root.join("link"))?;
        work.git(&["add", "-N", "new\nfile", "link"])?;
        work.git(&["rm", "--cached", "-f", "removed"])?;
        fs::remove_file(root.join("deleted"))?;
        fs::set_permissions(root.join("tool"), fs::Permissions::from_mode(0o755))?;
        for file in ["README.md", plugin] {
            fs::write(root.join(file), "live")?;
        }
        let index = fs::read(root.join(".git/index"))?;
        let objects = work.git(&["count-objects", "-v"])?;
        let src = Source(root.to_owned());
        let s = Sandbox::new()?;
        let object_times = || -> Result<Vec<_>> {
            let mut entries = Vec::new();
            for entry in fs::read_dir(root.join(".git/objects"))? {
                for file in fs::read_dir(entry?.path())? {
                    let file = file?;
                    entries.push((file.path(), file.metadata()?.modified()?));
                }
            }
            entries.sort();
            Ok(entries)
        };
        let times = object_times()?;
        s.import_trees(&src, &base, &base)?;
        let tree = s.snapshot(&src, &base)?;
        let blob = |p: &str| s.git(&["cat-file", "blob", &format!("{tree}:{p}")]);
        assert_eq!(blob("config")?, "disk");
        assert_eq!(blob("new\nfile")?, "intent");
        assert_eq!(blob("link")?, "config");
        assert_eq!(blob("README.md")?, "base");
        assert_eq!(blob(plugin)?, "base");
        for name in ["untracked", "removed", "deleted"] {
            assert!(blob(name).is_err());
        }
        assert!(s.git(&["ls-tree", &tree, "tool"])?.starts_with("100755"));
        assert!(s.git(&["ls-tree", &tree, "link"])?.starts_with("120000"));
        assert_eq!(tree, s.snapshot(&src, &base)?);
        fs::write(root.join("config"), "later")?;
        assert_ne!(tree, s.snapshot(&src, &base)?);
        fs::remove_file(root.join(driver))?;
        let removed = s.snapshot(&src, &base)?;
        assert!(s.git(&["ls-tree", &removed, driver])?.is_empty());
        assert_eq!(index, fs::read(root.join(".git/index"))?);
        assert_eq!(times, object_times()?);
        assert_eq!(objects, work.git(&["count-objects", "-v"])?);
        Ok(())
    }
}
