#!/usr/bin/env bash
# Real Git repositories. Fake the Nix store, system profiles and sudo so the
# same tests run in an unprivileged Nix sandbox, without a network or daemon.
set -euo pipefail
script=$(realpath "$1")
lockMerge=$(realpath "${2:-$(dirname "$script")/merge-lock.jq}")
export lockMerge
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export work HOME="$work" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_OPTIONAL_LOCKS=0
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.org GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.org
export checkout="$work/dev" host=fixture
up="$work/upstream"
cd "$work"

git init -q -b main "$up"
mkdir -p "$up/modules/agents/pi-roam/plugins"
echo original > "$up/modules/agents/pi-roam/plugins/live"
printf 'top\n1\n2\n3\n4\nbottom\n' > "$up/config"
echo before > "$up/flake.lock"
echo .env > "$up/.gitignore"
touch "$up/deleted" "$up/removed" "$up/tool"
echo original-name > "$up/renamed"
git -C "$up" add -A
git -C "$up" commit -qm base
git clone -q "$up" "$checkout"
git -C "$checkout" tag local-tag
printf 'upstream\n1\n2\n3\n4\nbottom\n' > "$up/config"
echo after > "$up/flake.lock"
echo remote > "$up/modules/agents/pi-roam/plugins/live"
git -C "$up" mv renamed destination
git -C "$up" commit -qam upstream

# A successful switch must get exactly the system that was built.
readlink() {
  if [[ $* == '-e /run/current-system /nix/var/nix/profiles/system' ]]; then
    cat "$work/systems"
  else
    command readlink "$@"
  fi
}
nix() {
  case $1 in
    store)
      [[ $* == "store add --name source "* ]] || exit 10
      rm -rf "$work/store"
      cp -r "$5" "$work/store"
      echo "$work/store" ;;
    build)
      [[ $* == "build --no-link --profile "*"/profile --no-update-lock-file --print-out-paths path:$work/store#nixosConfigurations.fixture.config.system.build.toplevel" ]] || exit 11
      case ${simulate:-} in
        failure) exit 12 ;;
        edit) echo during-build >> "$checkout/config" ;;
        switch) echo replaced > "$work/systems" ;;
        plugin) echo applied > "$checkout/modules/agents/pi-roam/plugins/live" ;;
        fetch) git -C "$checkout" update-ref refs/remotes/origin/main HEAD ;;
      esac
      echo /nix/store/built ;;
    *) exit 13 ;;
  esac
}
sudo() { echo "$*" > "$work/activated"; }
export -f readlink nix sudo
update() { bash "$script" "$@"; }
reject() {
  if update "$@" >out 2>err; then echo "Expected failure: $*" >&2; exit 1; fi
  [[ ! -s out && ! -e activated ]]
}

echo previous > systems
# Diverged main, staged followed by unstaged edits, intent-to-add, rename,
# symlink, deletions, chmod, live plugin and secret files in the same tree.
cd "$checkout"
echo local > local-commit
git add local-commit
git commit -qm local
sed -i 's/bottom/staged/' config
git add config
sed -i 's/staged/working/' config
echo intent > $'new\nmodule.nix'
ln -s config link
git add -N $'new\nmodule.nix' link
git rm -q removed
rm deleted
chmod +x tool
echo mine > renamed
echo local > modules/agents/pi-roam/plugins/live
touch .env unrelated
cp .git/index "$work/index"
echo sentinel > .git/FETCH_HEAD
head=$(git rev-parse HEAD)
cd "$work"
[[ $(update --sync-clean build) == /nix/store/built ]]
cmp index dev/.git/index
[[ $(git -C dev rev-parse HEAD) == "$head" && $(cat dev/.git/FETCH_HEAD) == sentinel ]]
[[ $(git -C dev rev-parse origin/main) == "$(git -C "$up" rev-parse HEAD)" ]]
[[ $(git -C dev tag) == local-tag && $(cat dev/flake.lock) == before ]]
[[ $(cat store/flake.lock) == after && $(cat store/local-commit) == local ]]
[[ $(head -1 store/config) == upstream && $(tail -1 store/config) == working ]]
[[ $(cat $'store/new\nmodule.nix') == intent && -L store/link && -x store/tool ]]
[[ ! -e store/deleted && ! -e store/removed && $(cat store/destination) == mine ]]
[[ ! -e store/.git && ! -e store/.env && ! -e store/unrelated ]]
[[ $(cat store/modules/agents/pi-roam/plugins/live) == remote ]]
[[ $(cat dev/modules/agents/pi-roam/plugins/live) == local ]]

# Conflicts, Git operations, failed builds and stale candidates never switch.
echo local-pin > dev/flake.lock
reject --cached switch
grep -q flake.lock err
cmp index dev/.git/index
[[ $(cat dev/flake.lock) == local-pin ]]
echo before > dev/flake.lock
touch dev/.git/index.lock
reject --cached switch
rm dev/.git/index.lock
git -C dev switch -qc experiment
reject --cached switch
git -C dev switch -q main
git -C dev update-index --skip-worktree local-commit
reject --cached switch
grep -q 'Sparse checkouts' err
git -C dev update-index --no-skip-worktree local-commit
reject --sync-clean source
reject switch extra
(exec 9<dev; flock -n 9; reject --cached switch; grep -q 'Another update' err)
simulate=failure reject --cached switch
simulate=switch reject --cached switch
grep -q 'changed during' err
simulate=edit reject --cached switch
grep -q 'changed during' err
[[ $(tail -1 dev/config) == during-build ]]
update --cached switch
[[ $(cat activated) == '-n nixos-rebuild switch --store-path /nix/store/built' ]]
rm activated
# A previous activation can fail after setting both links. Still retry.
printf '/nix/store/built\n/nix/store/built\n' > systems
update --cached switch
[[ -e activated ]]
rm activated
simulate=fetch reject --cached switch
grep -q 'changed during' err

# Only a clean checkout may advance. Protect new work during a build, even
# when the edit doesn't affect the Nix closure. Never overwrite ignored files.
export checkout="$work/clean"
git clone -q "$up" clean
old=$(git -C clean rev-parse HEAD)
echo latest > "$up/flake.lock"
git -C "$up" commit -qam latest
simulate=failure reject --sync-clean build
[[ $(git -C clean rev-parse HEAD) == "$old" ]]
simulate=plugin update --sync-clean build
[[ $(git -C clean rev-parse HEAD) == "$old" ]]
git -C clean restore modules/agents/pi-roam/plugins/live
update --sync-clean build
[[ $(git -C clean rev-parse HEAD) == "$(git -C "$up" rev-parse HEAD)" ]]
echo private > clean/.env
echo public > "$up/.env"
git -C "$up" add -f .env
git -C "$up" commit -qm collision
update --sync-clean build
[[ $(cat clean/.env) == private && $(cat store/.env) == public ]]
git -C "$up" switch -qc rewrite "$old"
echo rewritten > "$up/flake.lock"
git -C "$up" commit -qam rewrite
git -C "$up" branch -f main HEAD
reject build
grep -q 'Cannot refresh' err
git -C clean remote set-url origin "$work/missing"
reject build
[[ $(update --cached source) == "$work/store" ]]

# A local update to a floating input must not block the next scheduled
# bump. Keep the whole newer pin and independent local config changes.
pin() {
  jq -n --argjson time "$1" --arg ref "${2:-main}" '{
    version: 7, root: "root", nodes: {
      root: {inputs: {app: "app"}},
      app: {
        original: {type: "github", owner: "org", repo: "app", ref: $ref},
        locked: {type: "github", owner: "org", repo: "app",
                 lastModified: $time, rev: "rev-\($time)", narHash: "hash-\($time)"}
      }
    }
  }'
}
git -C "$up" switch -q main
pin 10 > "$up/flake.lock"
git -C "$up" commit -qam baseline
export checkout="$work/pins"
git clone -q "$up" pins
pin 30 > "$up/flake.lock"
git -C "$up" commit -qam bot
pin 20 | jq '.nodes.root.inputs.local = "local" | .nodes.local = {flake:false}' > pins/flake.lock
cp pins/flake.lock local-lock
update
[[ -e activated ]]
rm activated
cmp local-lock pins/flake.lock
jq -e '.nodes.local.flake == false and .nodes.app.locked.rev == "rev-30" and
       .nodes.app.locked.narHash == "hash-30"' store/flake.lock
pin 40 > pins/flake.lock
update --cached build
cmp pins/flake.lock store/flake.lock
pin 5 > pins/flake.lock
reject --cached switch
grep -q 'conflicting flake.lock input: app' err
pin 40 feature > pins/flake.lock
reject --cached switch
grep -q 'conflicting flake.lock input: app' err
echo 'os-update tests passed'
