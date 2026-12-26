{
  commandHelp,
  config,
  networkReady,
  pkgs,
  ...
}:

let
  rcloneConfig = "${config.xdg.configHome}/rclone/rclone.conf";
  # Reconcile Drive periodically even without upstream commits so Drive-only drift heals.
  reconcileInterval = 6 * 60 * 60;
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
      pkgs.findutils
      pkgs.rclone
      pkgs.util-linux
    ];
    runtimeEnv = {
      GIT_TERMINAL_PROMPT = "0";
      GIT_LFS_SKIP_SMUDGE = "0";
    };
    text = ''
      ${commandHelp "personal-sync [--force] [RCLONE_FLAGS...]" "Mirror personal documents from GitHub to Google Drive. Use --force to bypass the revision check or --dry-run to preview Drive changes."}
      umask 077
      export RCLONE_CONFIG="''${RCLONE_CONFIG:-${rcloneConfig}}"
      state="''${STATE_DIRECTORY:-${config.xdg.stateHome}/personal-sync}"
      mkdir -p "$state"
      cd "$state"
      exec 9>sync.lock
      flock -n 9 || { echo "personal-sync is already running" >&2; exit 0; }

      force=0
      if [[ ''${1:-} == --force ]]; then
        force=1
        shift
      fi

      [[ -d repo/.git ]] || git init -q -b main repo
      git -C repo remote get-url origin >/dev/null 2>&1 ||
        git -C repo remote add origin https://github.com/davidgasquez/personal.git
      git -C repo fetch --depth 1 --no-tags origin main
      rev=$(git -C repo rev-parse FETCH_HEAD)
      stamp="$rev ${filters}"
      now=$(date +%s)
      if (( ! force && $# == 0 )) &&
        [[ ! -v RCLONE_DRY_RUN && -f last-synced-rev && "$(<last-synced-rev)" == "$stamp" ]]; then
        last_sync=$(stat -c %Y last-synced-rev)
        if (( now >= last_sync && now - last_sync < ${toString reconcileInterval} )); then
          exit 0
        fi
      fi

      git -C repo reset --hard "$rev"
      git -C repo lfs pull origin

      # Only publish tracked files. Hard links keep smudged LFS data without
      # allocating another copy or deleting unrelated files from the cache.
      snapshot=$(mktemp -d "$PWD/publish.XXXXXXXX")
      trap 'rm -rf -- "$snapshot"' EXIT
      (
        cd repo
        git ls-files -z | xargs -0 -r cp -lP --parents -t "$snapshot" --
      )
      rclone sync "$snapshot" personal-drive: \
        --filter-from ${filters} \
        --drive-use-trash \
        --checksum --max-delete 10 --verbose "$@"
      # Only a successful, unmodified sync counts as published.
      if [[ $# == 0 && ! -v RCLONE_DRY_RUN ]]; then
        printf '%s\n' "$stamp" > last-synced-rev.tmp
        mv -f last-synced-rev.tmp last-synced-rev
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
      ExecCondition = networkReady;
      ExecStart = "${sync}/bin/personal-sync";
      StateDirectory = "personal-sync";
      StateDirectoryMode = "0700";
      TimeoutStartSec = "1h";
      TimeoutStopSec = "2min";
    };
  };

  systemd.user.timers.personal-sync = {
    Unit.Description = "Publish personal documents to Google Drive every 15 minutes";
    Timer = {
      OnCalendar = "*:0/15";
      OnBootSec = "2min";
    };
    Install.WantedBy = [ "timers.target" ];
  };
}
