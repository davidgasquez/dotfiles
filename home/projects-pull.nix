{
  config,
  lib,
  pkgs,
  ...
}:

let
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
        timeout 2m git pull --ff-only --no-rebase --no-autostash --no-all --no-recurse-submodules 2>&1); then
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
      [[ -d "$HOME/projects" ]] || exit 0
      find "$HOME/projects" -name .git -prune -printf '%h\0' |
        xargs -0 -r -n1 -P4 ${lib.getExe pullRepo}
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
