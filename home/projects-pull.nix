{ pkgs, ... }:

let
  pull = pkgs.writeShellApplication {
    name = "projects-pull";
    runtimeInputs = [
      pkgs.gitMinimal
      pkgs.git-lfs
      pkgs.openssh
      pkgs.findutils
      pkgs.coreutils
    ];
    text = ''
      export GIT_TERMINAL_PROMPT=0
      export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=15"

      projects="$HOME/projects"
      [ -d "$projects" ] || exit 0

      pull_repo() {
        local repo="''${1%/.git}"
        local status out rc=0
        local log=("Checking $repo")

        if ! git -C "$repo" symbolic-ref -q HEAD >/dev/null; then
          log+=("Skipping: detached HEAD or invalid repository")
        elif ! git -C "$repo" rev-parse --verify '@{upstream}' >/dev/null 2>&1; then
          log+=("Skipping: no upstream")
        elif ! status=$(git -C "$repo" status --porcelain --untracked-files=normal); then
          rc=1
        elif [ -n "$status" ]; then
          log+=("Skipping: uncommitted changes")
        elif ! out=$(timeout 2m git -C "$repo" pull --ff-only --no-rebase --no-autostash \
          --no-all --no-recurse-submodules 2>&1); then
          [ -n "$out" ] && log+=("$out")
          log+=("Could not update $repo; leaving it for manual attention")
          rc=1
        elif [ -n "$out" ]; then
          log+=("$out")
        fi

        if [ "$rc" -ne 0 ]; then
          printf '%s\n' "''${log[@]}" >&2
        else
          printf '%s\n' "''${log[@]}"
        fi
        return "$rc"
      }

      failed=0
      running=0
      while IFS= read -r -d ''' marker; do
        pull_repo "$marker" &
        running=$((running + 1))
        if [ "$running" -ge 4 ]; then
          wait -n || failed=1
          running=$((running - 1))
        fi
      done < <(find "$projects" -name .git -prune -print0)

      while [ "$running" -gt 0 ]; do
        wait -n || failed=1
        running=$((running - 1))
      done
      exit "$failed"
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
      ExecStart = "${pull}/bin/projects-pull";
      TimeoutStartSec = "30min";
    };
  };

  systemd.user.timers.projects-pull = {
    Unit.Description = "Update project repositories once after boot";
    Timer.OnBootSec = "2min";
    Install.WantedBy = [ "timers.target" ];
  };
}
