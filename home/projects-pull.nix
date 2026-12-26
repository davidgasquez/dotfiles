{
  commandHelp,
  config,
  lib,
  networkReady,
  pkgs,
  ...
}:

let
  fastForward = pkgs.writeShellScript "fast-forward-project" ''
    set -eu
    ${commandHelp "fast-forward-project" "Fetch the current branch's upstream and fast-forward a clean checkout."}
    # Fetch the configured branch explicitly so a deleted upstream fails rather
    # than looking like a successful fetch of a stale tracking ref.
    branch=$(git symbolic-ref HEAD)
    head=$(git rev-parse --verify HEAD)
    tracking=$(git for-each-ref --format='%(upstream:remotename) %(upstream:remoteref) %(upstream)' "$branch")
    read -r remote ref upstream <<< "$tracking"
    [[ -n "$upstream" ]]
    git fetch --no-all --no-prune --no-tags --no-recurse-submodules --no-write-fetch-head -- "$remote" "$ref"

    tip=$(git rev-parse --verify "$upstream")
    base=$(git merge-base "$head" "$tip") || {
      echo "Could not establish a common ancestor with upstream" >&2
      exit 1
    }
    if [[ "$base" == "$tip" ]]; then
      echo "Already up to date"
    elif [[ "$base" != "$head" ]]; then
      echo "Skipping: diverged from upstream"
    else
      # The user may have switched branches or started editing during fetch.
      changes=$(git status --porcelain --untracked-files=normal)
      if [[ -n "$changes" || $(git symbolic-ref -q HEAD) != "$branch" || $(git rev-parse HEAD) != "$head" ]]; then
        echo "Skipping: checkout changed during fetch"
      else
        git -c submodule.recurse=false merge --ff-only --no-autostash --no-overwrite-ignore "$tip"
      fi
    fi
  '';

  pullRepo = pkgs.writeShellApplication {
    name = "pull-project";
    runtimeInputs = [
      config.programs.git.package
      config.programs.git.lfs.package
      pkgs.openssh
      pkgs.coreutils
      pkgs.util-linux
    ];
    runtimeEnv = {
      GIT_TERMINAL_PROMPT = "0";
      GIT_SSH_COMMAND = "ssh -o BatchMode=yes -o ConnectTimeout=15";
    };
    text = ''
      ${commandHelp "pull-project PATH" "Check a single repository and fast-forward it if clean."}
      cd -- "$1"
      if ! git symbolic-ref -q HEAD >/dev/null; then
        result="Skipping: detached HEAD or invalid repository"
      elif ! git rev-parse --verify '@{upstream}' >/dev/null 2>&1; then
        result="Skipping: no upstream"
      elif ! changes=$(git status --porcelain --untracked-files=normal); then
        echo "Could not check $1" >&2
        exit 1
      elif [[ -n "$changes" ]]; then
        result="Skipping: uncommitted changes"
      # Linked worktrees share remote refs and must not fetch concurrently.
      elif ! result=$(flock "$(git rev-parse --git-common-dir)" \
        timeout 2m ${fastForward} 2>&1); then
        printf 'Could not update %s\n%s\n' "$1" "$result" >&2
        exit 1
      fi
      printf 'Checking %s\n%s\n' "$1" "$result"
    '';
  };

  pull = pkgs.writeShellApplication {
    name = "projects-pull";
    runtimeInputs = [ pkgs.findutils ];
    text = ''
      ${commandHelp "projects-pull" "Fast-forward clean repositories under ~/projects. Skip symlinks, nested checkouts and diverged branches."}
      # Stop at the checkout, including linked worktrees. Never enter submodules,
      # nested fixtures or symlinks such as ~/projects/nixos.
      shopt -s dotglob nullglob
      repositories() {
        local dir
        [[ -d $1 && ! -L $1 ]] || return 0
        if [[ -e $1/.git ]]; then
          printf '%s\0' "$1"
          return
        fi
        for dir in "$1"/*; do
          repositories "$dir"
        done
      }
      repositories "$HOME/projects" | xargs -0 -r -n1 -P4 ${lib.getExe pullRepo}
    '';
  };
in
{
  home.packages = [ pull ];

  systemd.user.services.projects-pull = {
    Unit = {
      Description = "Fast-forward clean repositories under ~/projects";
      ConditionPathIsDirectory = "%h/projects";
    };
    Service = {
      Type = "oneshot";
      ExecCondition = networkReady;
      ExecStart = lib.getExe pull;
      TimeoutStartSec = "30min";
    };
  };

  systemd.user.timers.projects-pull = {
    Unit.Description = "Update project repositories once after boot";
    Timer.OnBootSec = "2min";
    Install.WantedBy = [ "timers.target" ];
  };
}
