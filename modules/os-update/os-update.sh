# The installed wrapper sets checkout and host. Only switch needs privileges.
: "${checkout:?}" "${host:?}"
set -euo pipefail
shopt -s inherit_errexit

usage() {
  cat <<'EOF'
Usage: os-update
       os-update [--cached | --sync-clean] source|build|switch

Combine origin/main with local commits and tracked working files on main.
Use git add -N for new files. No stash, commit, push or edits to dirty files.
Pi Roam plugins are live from the checkout, not part of this overlay.

  source  Print the immutable merged source path, without building
  build   Build once and print the system store path, without switching
  switch  Build and switch this host with sudo -n nixos-rebuild

By default fetch only origin/main. --cached skips Git fetch, not Nix downloads.
--sync-clean also fast-forwards a clean checkout after a successful build.
With no arguments, run the same update as at startup (--sync-clean switch).
EOF
}

die() { echo "os-update: $*" >&2; exit 1; }
refresh=true
sync=false
if (( $# == 0 )); then set -- --sync-clean switch; fi
case ${1:-} in
  --cached) refresh=false; shift ;;
  --sync-clean) sync=true; shift ;;
esac
case ${1:-} in
  -h|--help) usage; exit 0 ;;
  source|build|switch) action=$1 ;;
  *) usage >&2; exit 64 ;;
esac
[[ $# == 1 && ( $action != source || $sync == false ) ]] || { usage >&2; exit 64; }

# Don't inherit a caller's alternate index, worktree, hooks or fetch policies.
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
unset GIT_CONFIG GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_ASKPASS SSH_ASKPASS
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=15'
export GIT_NO_REPLACE_OBJECTS=1 GIT_OPTIONAL_LOCKS=0
localgit() { git -C "$checkout" -c core.hooksPath=/dev/null "$@"; }

# The scheduled service holds the same directory lock through activation.
if [[ $action == switch ]]; then
  exec 9<"$checkout"
  flock -n 9 || die 'Another update is running'
fi

check_checkout() {
  local marker
  [[ $(localgit branch --show-current) == main ]] || die 'Updates require /etc/nixos on main'
  for marker in index.lock MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply sequencer BISECT_START; do
    [[ ! -e $gitdir/$marker ]] || die "Git operation in progress ($marker)"
  done
  localgit ls-files -u > "$tmp/unmerged"
  [[ ! -s $tmp/unmerged ]] || die 'Resolve unmerged files first'
  localgit ls-files -v > "$tmp/files"
  if grep -q '^[Ss] ' "$tmp/files"; then die 'Sparse checkouts are not supported'; fi
}

# This check is intentionally broader than the Nix input. Don't advance HEAD
# under an editor even if its only work is a new, untracked plugin or docs.
clean() {
  ! grep -q '^[a-z] ' "$tmp/files" &&
    localgit status --porcelain=v1 --untracked-files=normal > "$tmp/status" &&
    [[ ! -s $tmp/status ]]
}

# Build a fresh index in the disposable repository. Membership comes from
# the real index; content and modes come from disk, including git add -N.
# The plugin directory is read live via Home Manager, not from the Nix store.
# Don't let edits there or to repo documentation block a system update.
snapshot() {
  local path
  local -a live=(modules/agents/pi-roam/plugins .github README.md AGENTS.md)
  local -a paths=(.)
  for path in "${live[@]}"; do paths+=(":(exclude)$path"); done
  git read-tree --empty
  localgit ls-files -sz -- "${paths[@]}" | git update-index -z --index-info
  git --work-tree="$checkout" add -u
  git ls-tree -rz "$base" -- "${live[@]}" | git update-index -z --index-info
  git write-tree
}

systems() { readlink -e /run/current-system /nix/var/nix/profiles/system; }

tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
gitdir=$(localgit rev-parse --absolute-git-dir)
check_checkout
head=$(localgit rev-parse HEAD)
before=$(systems)
if $sync && ! clean; then sync=false; fi
if $refresh; then
  timeout 2m git -C "$checkout" -c core.hooksPath=/dev/null fetch \
    --no-all --no-tags --no-prune --no-prune-tags --no-recurse-submodules \
    --no-auto-maintenance --no-write-fetch-head --refmap= origin \
    refs/heads/main:refs/remotes/origin/main || die 'Cannot refresh origin/main; refusing a stale update'
fi
upstream=$(localgit rev-parse --verify 'refs/remotes/origin/main^{commit}')
base=$(localgit merge-base --all "$head" "$upstream") || die 'No common history with origin/main'
[[ $base != *$'\n'* ]] || die 'Multiple merge bases; reconcile main manually'

# Share existing objects read-only. All new objects and the index live in tmp.
git clone -q --shared --no-checkout --single-branch --no-tags -- "$checkout" "$tmp/repo"
cd "$tmp/repo"
# Scope the generated lock's merge driver to this disposable repository.
export lockMerge
echo '/flake.lock merge=flake' > .git/info/attributes
# Git expands the exported path when it invokes the driver.
# shellcheck disable=SC2016
git config merge.flake.driver 'jq -es -f "$lockMerge" %O %A %B > %A.new && mv %A.new %A'
working=$(snapshot)
echo "os-update: host=$host head=$head upstream=$upstream working=$working" >&2
# Even a conflicted merge prints a tree ID. Never use it unless Git succeeded.
if ! merged=$(git merge-tree --write-tree --name-only --merge-base="$base" "$upstream" "$working"); then
  printf '%s\n' "$merged" >&2
  die 'Cannot combine local changes and origin/main. Reconcile them manually; no switch attempted.'
fi
git read-tree "$merged"
git checkout-index -a --prefix="$tmp/source/"
[[ -f $tmp/source/flake.lock ]] || die 'Missing flake.lock'
source=$(nix store add --name source "$tmp/source")
echo "os-update: merged=$merged lock=$(git rev-parse "$merged:flake.lock") source=$source" >&2

if [[ $action != source ]]; then
  # Keep the output alive through the state recheck and manual activation.
  system=$(nix build --no-link --profile "$tmp/profile" --no-update-lock-file --print-out-paths \
    "path:$source#nixosConfigurations.$host.config.system.build.toplevel")
  echo "os-update: built=$system" >&2
fi

# A build can take minutes. Refuse to switch a stale candidate after another
# activation, edit, commit, branch change or fetch. No automatic conflict fix.
check_checkout
current=$(localgit rev-parse HEAD refs/remotes/origin/main)
now=$(snapshot)
after=$(systems)
[[ $current == "$head"$'\n'"$upstream" && $now == "$working" && $after == "$before" ]] ||
  die 'Checkout or system changed during the build; retry with the new state'

# This is only a convenience for clean machines (including live plugins).
# Never depend on advancing the checkout for the deployment itself.
if $sync && [[ $head == "$base" && $head != "$upstream" ]] && clean; then
  localgit merge --ff-only --no-autostash --no-overwrite-ignore --no-stat "$upstream" >&2 ||
    echo 'os-update: checkout could not fast-forward; using the built snapshot' >&2
fi

case $action in
  source) echo "$source" ;;
  build) echo "$system" ;;
  switch) sudo -n nixos-rebuild switch --store-path "$system" ;;
esac
