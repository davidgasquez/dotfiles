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
      pkgs.gitMinimal
      pkgs.git-lfs
      pkgs.rclone
    ];
    text = ''
      cd "$STATE_DIRECTORY"
      if [ ! -d repo ]; then
        git clone --depth 1 --branch main --single-branch https://github.com/davidgasquez/personal.git repo
      fi
      cd repo
      git fetch --depth 1 origin main
      git reset --hard FETCH_HEAD

      rev=$(git rev-parse HEAD)
      last_rev="$STATE_DIRECTORY/last-synced-rev"
      if [ "$#" -eq 0 ] && [ -f "$last_rev" ] && [ "$(cat "$last_rev")" = "$rev" ]; then
        exit 0
      fi

      rclone sync . personal-drive: \
        --filter-from ${filters} \
        --drive-use-trash \
        --checksum --max-delete 10 --verbose "$@"
      printf '%s\n' "$rev" > "$last_rev"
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
      Environment = [
        "GIT_TERMINAL_PROMPT=0"
        "RCLONE_CONFIG=${rcloneConfig}"
      ];
      TimeoutStartSec = "1h";
      TimeoutStopSec = "2min";
      UMask = "0077";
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
