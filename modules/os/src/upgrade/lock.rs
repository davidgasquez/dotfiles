// Treat each lock node as an indivisible value. Pin metadata cannot be mixed.
use super::{
    blocked,
    git::{Sandbox, display},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value};
use std::collections::BTreeSet;
use std::{
    fs,
    io::Write,
    process::{Command, Stdio},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LockPolicy {
    MergedByNode,
    Identical,
    FromOrigin,
    Local,
}

impl LockPolicy {
    pub fn label(self) -> &'static str {
        match self {
            Self::MergedByNode => "merged by node",
            Self::Identical => "identical",
            Self::FromOrigin => "from origin/main",
            Self::Local => "local",
        }
    }

    pub fn token(self) -> &'static str {
        match self {
            Self::MergedByNode => "merged_by_node",
            Self::Identical => "identical",
            Self::FromOrigin => "from_origin_main",
            Self::Local => "local",
        }
    }
}

fn pin_identity(node: &Value) -> Option<(Value, u64, &str)> {
    let mut rest = node.clone();
    let pin = rest.get_mut("locked")?.as_object_mut()?;
    if pin.get("type")? != "github" {
        return None;
    }
    let ts = pin.remove("lastModified")?.as_u64()?;
    pin.remove("rev")?;
    pin.remove("narHash")?.as_str()?;
    Some((rest, ts, node["locked"]["rev"].as_str()?))
}

fn newer<'a>(base: &Value, remote: &'a Value, local: &'a Value) -> Option<&'a Value> {
    let (b, bt, br) = pin_identity(base)?;
    let (u, ut, ur) = pin_identity(remote)?;
    let (l, lt, lr) = pin_identity(local)?;
    if b != u || b != l || ut <= bt || lt <= bt || ut == lt || ur == br || lr == br {
        return None;
    }
    Some(if ut > lt { remote } else { local })
}

fn combine(mut b: Value, mut u: Value, mut l: Value) -> Result<Value> {
    let [base, up, local] = [&mut b, &mut u, &mut l].map(|v| v.get_mut("nodes").map(Value::take));
    let nodes = |v: Option<Value>| match v {
        Some(Value::Object(map)) => Ok(map),
        _ => blocked(
            "lock_invalid",
            "flake.lock has no 'nodes' object",
            "jq '.nodes | type' /etc/nixos/flake.lock",
        ),
    };
    let (base, up, local) = (nodes(base)?, nodes(up)?, nodes(local)?);
    if b["version"] != 7 || b != u || b != l {
        return blocked(
            "lock_conflict",
            "incompatible flake.lock headers",
            "git -C /etc/nixos diff origin/main -- flake.lock",
        );
    }
    let mut merged = Map::new();
    for key in base
        .keys()
        .chain(up.keys())
        .chain(local.keys())
        .collect::<BTreeSet<_>>()
    {
        let (a, r, w) = (base.get(key), up.get(key), local.get(key));
        let choice = if w == a || w == r {
            r
        } else if r == a {
            w
        } else if let (Some(b), Some(u), Some(l)) = (a, r, w)
            && let Some(new) = newer(b, u, l)
        {
            Some(new)
        } else {
            return blocked(
                "lock_conflict",
                format!(
                    "flake.lock input '{}' cannot be merged automatically",
                    display(key.as_bytes())
                ),
                "git -C /etc/nixos diff origin/main -- flake.lock",
            );
        };
        if let Some(v) = choice {
            merged.insert(key.clone(), v.clone());
        }
    }
    b["nodes"] = Value::Object(merged);
    Ok(b)
}

fn load(s: &Sandbox, tree: &str) -> Result<Vec<u8>> {
    let entry = s.bytes(&["ls-tree", tree, "--", "flake.lock"])?;
    if !entry.starts_with(b"100644 blob ") {
        return blocked(
            "lock_invalid",
            "missing regular flake.lock file",
            "git -C /etc/nixos status --short -- flake.lock",
        );
    }
    s.bytes(&["cat-file", "blob", &format!("{tree}:flake.lock")])
}

fn parse(raw: &[u8]) -> Result<Value> {
    let Ok(v) = serde_json::from_slice::<Value>(raw) else {
        return blocked(
            "lock_invalid",
            "flake.lock is not valid JSON",
            "jq empty /etc/nixos/flake.lock",
        );
    };
    if !v["nodes"].is_object() || v["version"] != 7 {
        return blocked(
            "lock_invalid",
            "flake.lock v7 with a 'nodes' object is required",
            "jq '{version, nodes: (.nodes | type)}' /etc/nixos/flake.lock",
        );
    }
    Ok(v)
}

pub(super) fn merge(
    s: &Sandbox,
    base: &str,
    up: &str,
    local: &str,
) -> Result<(String, LockPolicy)> {
    let (b, u, l) = (load(s, base)?, load(s, up)?, load(s, local)?);
    let lock = if l == u || l == b {
        parse(&u)?;
        None
    } else if u == b {
        parse(&l)?;
        None
    } else {
        let (base, remote, work) = (parse(&b)?, parse(&u)?, parse(&l)?);
        let combined = combine(base, remote.clone(), work.clone())?;
        let resolved = if combined == remote {
            u.clone()
        } else if combined == work {
            l.clone()
        } else {
            let mut raw = serde_json::to_vec_pretty(&combined)?;
            raw.push(b'\n');
            raw
        };
        Some(resolved)
    };
    // Neutralize only this path for Git's text merger. Restore the complete
    // resolved lock after, and only after, a successful three-way tree merge.
    if let Some(raw) = lock {
        s.git(&["read-tree", local])?;
        s.set_file("flake.lock", &u)?;
        let adjusted = s.git(&["write-tree"])?;
        let merged = s.merge(base, up, &adjusted)?;
        s.git(&["read-tree", &merged])?;
        s.set_file("flake.lock", &raw)?;
        return Ok((
            s.git(&["write-tree"]).context("merged tree")?,
            LockPolicy::MergedByNode,
        ));
    }
    Ok((
        s.merge(base, up, local)?,
        if l == u {
            LockPolicy::Identical
        } else if l == b {
            LockPolicy::FromOrigin
        } else {
            LockPolicy::Local
        },
    ))
}

pub(super) struct Refresh {
    pub tree: String,
    inputs: usize,
    pub changes: Vec<String>,
    pub refs: Vec<String>,
    bytes: Vec<u8>,
    lock_changed: bool,
    pub fast_forwarded: bool,
    origin: String,
}

impl Refresh {
    pub fn summary(&self) -> String {
        let lock = if self.lock_changed {
            "updated"
        } else {
            "unchanged"
        };
        let mut out = format!("Checked {} inputs · flake.lock {lock}", self.inputs);
        if self.fast_forwarded {
            out.push_str(" · main fast-forwarded");
        }
        out.push('\n');
        super::format_path_preview(&mut out, "Changed", &self.changes);
        super::format_path_preview(&mut out, "Explicit refs", &self.refs);
        out
    }

    pub fn render(&self, as_json: bool) -> String {
        if as_json {
            let doc = serde_json::json!({
                "schema_version": crate::SCHEMA_VERSION, "command":"upgrade",
                "mode":"execute", "action":"refresh", "status":"ok", "exit_code":0,
                "origin_main":self.origin, "changes":self.changes, "refs":self.refs, "inputs":self.inputs, "lock_changed":self.lock_changed,
                "fast_forwarded":self.fast_forwarded, "activated":false, "dry_run":false
            });
            return format!("{doc}\n");
        }
        format!("{}Apply with os upgrade switch --cached\n", self.summary())
    }
}

// Report transitive inputs and non-flake repositories, too.
fn changes(old: &Value, new: &Value) -> Vec<String> {
    let nodes = |v: &Value| {
        v["nodes"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<BTreeSet<_>>()
    };
    let revision = |v: &Value| {
        if v.is_null() {
            return "∅".to_string();
        }
        let rev = v["rev"]
            .as_str()
            .or_else(|| v["narHash"].as_str())
            .unwrap_or("?");
        display(rev.chars().take(10).collect::<String>().as_bytes())
    };
    nodes(old)
        .union(&nodes(new))
        .filter_map(|name| {
            let a = &old["nodes"][name]["locked"];
            let b = &new["nodes"][name]["locked"];
            (a != b).then(|| {
                format!(
                    "{} {} → {}",
                    display(name.as_bytes()),
                    revision(a),
                    revision(b)
                )
            })
        })
        .collect()
}

// Resolve in the merged tree. A failed fetch, resolution or stale snapshot
// must never leave a partial lock in the real checkout.
pub(super) fn resolve(
    target: &super::Target,
    s: &Sandbox,
    before: &super::Snapshot,
    merged: &str,
    quiet: bool,
) -> Result<Refresh> {
    let dir = s.export(merged, "resolution")?;
    ensure!(
        dir.join("flake.nix").symlink_metadata()?.is_file(),
        "expected a regular flake.nix"
    );
    let status = Command::new(&target.nix)
        .args(["flake", "update", "--refresh", "--flake"])
        .arg(format!("path:{}", dir.display()))
        .env("GIT_TERMINAL_PROMPT", "0")
        .env(
            "GIT_SSH_COMMAND",
            "ssh -o BatchMode=yes -o ConnectTimeout=15",
        )
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(super::progress(quiet))
        .status()?;
    if !status.success() {
        return blocked(
            "refresh_failed",
            "nix flake update failed. The checkout lock was left intact.",
            if quiet {
                "Run 'os upgrade' without --quiet or --json for Nix diagnostics."
            } else {
                "See the Nix error above."
            },
        );
    }
    let bytes = fs::read(dir.join("flake.lock"))?;
    let lock = parse(&bytes)?;
    let root = lock["root"].as_str().context("missing lock root")?;
    let direct = lock["nodes"][root]["inputs"]
        .as_object()
        .context("missing root inputs")?;
    let refs = direct
        .iter()
        .filter_map(|(name, key)| {
            let original = &lock["nodes"][key.as_str()?]["original"];
            let reference = original["rev"]
                .as_str()
                .or_else(|| original["ref"].as_str())?;
            Some(format!(
                "{}@{}",
                display(name.as_bytes()),
                display(reference.as_bytes())
            ))
        })
        .collect();
    let local_lock = load(s, &before.local)?;
    let changes = changes(&parse(&local_lock)?, &lock);
    s.git(&["read-tree", merged])?;
    s.set_file("flake.lock", &bytes)?;
    Ok(Refresh {
        tree: s.git(&["write-tree"])?,
        inputs: direct.len(),
        refs,
        changes,
        lock_changed: bytes != local_lock,
        bytes,
        fast_forwarded: false,
        origin: before.refs.remote.clone(),
    })
}

// Publish only after any requested build and the caller's final snapshot check.
pub(super) fn publish(
    refresh: &mut Refresh,
    target: &super::Target,
    s: &Sandbox,
    before: &super::Snapshot,
    remote: &str,
    quiet: bool,
) -> Result<()> {
    let bytes = &refresh.bytes;
    let refs = &before.refs;
    let fast_forwarded = before.clean && target.source.fast_forward(s, refs, quiet)?;
    if before.clean && refs.base == refs.head && refs.head != refs.remote && !fast_forwarded {
        return blocked(
            "sync_failed",
            "Could not fast-forward main before saving flake.lock.",
            "git -C /etc/nixos status --short --branch",
        );
    }
    let expected = if fast_forwarded {
        load(s, remote)?
    } else {
        load(s, &before.local)?
    };
    if *bytes != expected {
        let path = target.source.0.join("flake.lock");
        let mut file = tempfile::NamedTempFile::new_in(&target.source.0)?;
        file.write_all(bytes)?;
        let meta = path.symlink_metadata()?;
        if !meta.is_file() || fs::read(&path)? != expected {
            return blocked(
                "snapshot_changed",
                "flake.lock changed during the refresh.",
                "git -C /etc/nixos diff HEAD -- flake.lock",
            );
        }
        file.as_file().set_permissions(meta.permissions())?;
        file.persist(path)?;
    }
    refresh.fast_forwarded = fast_forwarded;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn lock(n: u64) -> Value {
        json!({
            "root": "root",
            "version": 7,
            "nodes": {
                "root": { "inputs": { "pkg": "pkg" } },
                "pkg": {
                    "locked": {
                        "type": "github",
                        "lastModified": n,
                        "rev": format!("r{n}"),
                        "narHash": format!("h{n}")
                    }
                }
            }
        })
    }

    #[test]
    fn independent_edits_and_whole_pins_survive() {
        let mut local = lock(40);
        local["nodes"]["extra"] = json!({"flake": false});
        assert_eq!(combine(lock(10), lock(30), local.clone()).unwrap(), local);
        let mut old = lock(10);
        old["nodes"]["removed"] = json!({"flake": false});
        let mut remote = lock(30);
        remote["nodes"]["removed"] = json!({"flake": false});
        assert_eq!(combine(old, remote, lock(10)).unwrap(), lock(30));
    }

    #[test]
    fn refuse_downgrade_tie_changed_identity_and_version() {
        let mut tie = lock(30);
        tie["nodes"]["pkg"]["locked"]["rev"] = json!("other");
        let mut fork = lock(50);
        fork["nodes"]["pkg"]["locked"]["repo"] = json!("other");
        let mut v8 = lock(15);
        v8["version"] = json!(8);
        for input in [lock(5), tie, fork, v8] {
            assert!(combine(lock(10), lock(30), input).is_err());
        }
    }
}
