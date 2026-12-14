{ config, pkgs, ... }:

let
  rcloneConfig = "${config.xdg.configHome}/rclone/rclone.conf";
  filters = pkgs.writeText "personal-sync-filters" ''
    - /.personal-sync-backups/**
    - .git
    - .git/**
    - .gitignore
    - .gitattributes
    - .DS_Store
    - Thumbs.db
    - desktop.ini
    - *.swp
    - *.swo
    - .env
    - *.local
    - *.local.*
    - .venv/**
    - __pycache__/**
    - .pytest_cache/**
    - .ruff_cache/**
    - .mypy_cache/**
    - dist/**
    - build/**
    - *.tmp
    - *.bak
  '';
  sync = pkgs.writeShellApplication {
    name = "personal-sync";
    runtimeInputs = [
      config.programs.git.package
      config.programs.git.lfs.package
      pkgs.coreutils
      pkgs.rclone
      pkgs.util-linux
    ];
    runtimeEnv.GIT_TERMINAL_PROMPT = "0";
    text = ''
      umask 077
      state="''${STATE_DIRECTORY:-${config.xdg.stateHome}/personal-sync}"
      mkdir -p "$state"
      cd "$state"
      exec 9>sync.lock
      flock -n 9 || { echo "personal-sync is already running" >&2; exit 0; }

      [[ -d repo/.git ]] || git init -q -b main repo
      git -C repo remote get-url origin >/dev/null 2>&1 ||
        git -C repo remote add origin https://github.com/davidgasquez/personal.git
      git -C repo fetch --depth 1 origin main
      rev=$(git -C repo rev-parse FETCH_HEAD)
      stamp="$rev ${filters}"
      if [[ $# == 0 && -f last-synced-rev && "$(<last-synced-rev)" == "$stamp" ]]; then
        exit 0
      fi

      git -C repo reset --hard "$rev"
      rclone sync repo personal-drive: \
        --filter-from ${filters} \
        --drive-use-trash \
        --checksum --max-delete 10 --verbose "$@"
      # Only a successful, unmodified sync counts as published.
      if [[ $# == 0 && ! -v RCLONE_DRY_RUN ]]; then
        printf '%s\n' "$stamp" > last-synced-rev
      fi
    '';
  };
in
{
  home.packages = [ sync ];

  systemd.user.services.personal-sync = {
    Unit = {
      Description = "Publish personal documents from GitHub to Google Drive";
      ConditionPathExists = rcloneConfig;
    };
    Service = {
      Type = "oneshot";
      ExecStart = "${sync}/bin/personal-sync";
      StateDirectory = "personal-sync";
      StateDirectoryMode = "0700";
      Environment = [ "RCLONE_CONFIG=${rcloneConfig}" ];
      TimeoutStartSec = "1h";
      TimeoutStopSec = "2min";
    };
  };

  systemd.user.timers.personal-sync = {
    Unit.Description = "Publish personal documents to Google Drive every 15 minutes";
    Timer = {
      OnCalendar = "*:0/15";
      Persistent = true;
    };
    Install.WantedBy = [ "timers.target" ];
  };
}
