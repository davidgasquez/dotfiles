{
  commandHelp,
  config,
  lib,
  pkgs,
  palette,
  accent,
  ...
}:

let
  inherit (config.gtk) font;
  # Fixed commands can enter UWSM's graphical slice without desktop entry lookup.
  appScope = "${pkgs.systemd}/bin/systemd-run --user --scope --slice=app-graphical --quiet --collect --";
  recordingDirectory = "${config.xdg.userDirs.videos}/Recordings";
  recordingSignal = config.programs.waybar.settings.mainBar."custom/screen-record".signal;
  updateRecordingIndicator = "-${pkgs.systemd}/bin/systemctl --user kill --kill-whom=main --signal=SIGRTMIN+${toString recordingSignal} waybar.service";
  lock = pkgs.writeShellApplication {
    name = "lock-session";
    runtimeInputs = with pkgs; [
      coreutils
      findutils
    ];
    text = ''
      ${commandHelp "lock-session" "Lock the session with a random wallpaper."}
      read -r -d "" wallpaper < <(
        find ${lib.escapeShellArg "${config.home.homeDirectory}/Pictures/Wallpapers"} -type f \
          \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.webp' \) \
          -print0 2>/dev/null | shuf -z -n 1
      ) || wallpaper=""
      export HYPRLOCK_WALLPAPER="$wallpaper"
      exec ${lib.getExe config.programs.hyprlock.package}
    '';
  };
in
{
  home.packages = with pkgs; [
    libnotify
    playerctl
    brightnessctl
    wl-clipboard
    pavucontrol
    (writeShellApplication {
      name = "shortcuts";
      runtimeInputs = [
        config.programs.fuzzel.package
        hyprland
        jq
        util-linux
      ];
      text = ''
        ${commandHelp "shortcuts [--list]" "Search active Hyprland shortcuts in Fuzzel or print them with --list. Selecting a row only closes the menu."}
        list_shortcuts() {
          hyprctl -j binds | jq -r -f ${./shortcuts.jq} | column -t -s $'\t'
        }
        case "$*" in
          --list) list_shortcuts ;;
          "")
            # Discard the selection. Fuzzel returns 2 on Escape.
            list_shortcuts | fuzzel --dmenu --no-icons --counter --no-run-if-empty --match-mode=exact \
              --font='monospace:size=${toString font.size}' --width=64 \
              --prompt='Shortcuts  ' --placeholder='Filter by key or action' >/dev/null || [[ $? == 2 ]]
            ;;
          *) echo 'Usage: shortcuts [--list]' >&2; exit 2 ;;
        esac
      '';
    })
    (writeShellApplication {
      name = "screen-record";
      runtimeInputs = [
        systemd
        util-linux
      ];
      text = ''
        ${commandHelp "screen-record" "Start recording the focused monitor or stop the active recording. Videos are saved in ${recordingDirectory}."}
        exec 9>"$XDG_RUNTIME_DIR/screen-record.lock"
        flock -n 9 || exit 0
        if systemctl --user is-active --quiet screen-record.service; then
          systemctl --user stop screen-record.service
        else
          systemctl --user start screen-record.service
        fi
      '';
    })
    (writeShellApplication {
      name = "open-project";
      runtimeInputs = [
        config.programs.fuzzel.package
        config.programs.git.package
        coreutils
      ];
      text = ''
        ${commandHelp "open-project" "Choose a directory from ~/projects. Press Enter for Zed or Ctrl+Enter for T3 Code."}
        # One sorted snapshot, including hidden directories and directory symlinks.
        shopt -s dotglob nullglob
        projects=("$HOME"/projects/*/)
        count=''${#projects[@]}
        (( count )) || exit 0
        projects=("''${projects[@]%/}")
        lines=${toString config.programs.fuzzel.settings.main.lines}
        if (( count < lines )); then lines=$count; fi

        # Fuzzel displays streamed rows but resolves icons at EOF. Publish every
        # name first, then fill a private icon cache without blocking selection.
        workers=4
        load_icons() {
          local i icon changes
          for ((i = $1; i < count; i += workers)); do
            icon=folder-development
            if changes=$(git --no-optional-locks -C "''${projects[i]}" status --porcelain --untracked-files=normal 2>/dev/null) && [[ -n $changes ]]; then
              icon=folder-yellow-development
            fi
            # The menu may already have closed and removed its cache.
            [[ -d $icons ]] || return 0
            ln -s "${config.gtk.iconTheme.package}/share/icons/${config.gtk.iconTheme.name}/48x48/places/$icon.svg" "$icons/$i.svg"
          done
        }
        list_projects() {
          local i name
          for i in "''${!projects[@]}"; do
            name=''${projects[i]##*/}
            printf '%s\0icon\x1f%s/%s.svg\n' "''${name//[![:print:]]/ }" "$icons" "$i"
          done
          for ((i = 0; i < workers && i < count; i++)); do
            load_icons "$i" &
          done
          wait
        }

        fuzzel_status=0
        selection=$(
          icons=$(mktemp -d "$XDG_RUNTIME_DIR/open-project.XXXXXXXX") || exit 1
          trap 'rm -rf -- "$icons"' EXIT
          fuzzel --dmenu --lines="$lines" --index --only-match --no-run-if-empty \
            '--override=key-bindings.custom-1=Control+Return Control+KP_Enter' < <(list_projects)
        ) || fuzzel_status=$?
        [[ $selection =~ ^[0-9]+$ ]] || exit 0
        project="''${projects[selection]}"
        case "$fuzzel_status" in
          0) exec ${appScope} zeditor --new -- "$project" ;;
          10) exec open-t3-project "$project" ;;
        esac
      '';
    })
    (writeShellApplication {
      name = "clipboard-history";
      runtimeInputs = [
        config.services.cliphist.package
        config.programs.fuzzel.package
        wl-clipboard
        coreutils
      ];
      text = ''
        ${commandHelp "clipboard-history [--delete]" "Copy a saved clipboard entry or use --delete to remove the selected entry."}
        prompt='Clipboard > '
        if [ "''${1:-}" = --delete ]; then
          prompt='Delete clipboard > '
        fi
        selection=$(cliphist list | fuzzel --dmenu --with-nth=2 --only-match --no-run-if-empty --prompt="$prompt") || exit 0
        [ -n "$selection" ] || exit 0
        if [ "''${1:-}" = --delete ]; then
          printf '%s\n' "$selection" | cliphist delete
          exit 0
        fi
        umask 077
        content=$(mktemp "$XDG_RUNTIME_DIR/clipboard-history.XXXXXXXX")
        trap 'rm -f "$content"' EXIT
        printf '%s\n' "$selection" | cliphist decode > "$content"
        wl-copy < "$content"
      '';
    })
  ];

  programs.fuzzel = {
    enable = true;
    settings = {
      main = {
        font = "${font.name}:size=${toString (font.size + 1)}";
        icon-theme = config.gtk.iconTheme.name;
        terminal = "${lib.getExe config.programs.ghostty.package} +new-window -e";
        launch-prefix = "${pkgs.uwsm}/bin/uwsm-app --";
        lines = 10;
        minimal-lines = true;
        width = 56;
        line-height = 24;
        image-size-ratio = 0;
        horizontal-pad = 20;
        vertical-pad = 20;
        inner-pad = 10;
      };
      border = {
        radius = 8;
        width = 1;
        selection-radius = 4;
      };
      colors = lib.mapAttrs (_: color: "${lib.removePrefix "#" color.hex}ff") {
        background = palette.base;
        text = palette.text;
        prompt = palette.subtext1;
        placeholder = palette.overlay1;
        input = palette.text;
        match = accent;
        selection = palette.surface2;
        selection-text = palette.text;
        selection-match = accent;
        counter = palette.overlay1;
        border = accent;
      };
    };
  };

  programs.hyprshot = {
    enable = true;
    package = pkgs.hyprshot.overrideAttrs (old: {
      patches = (old.patches or [ ]) ++ [ ./hyprshot.patch ];
    });
    saveLocation = "${config.home.homeDirectory}/Pictures/Screenshots";
  };

  systemd.user.services.screen-record = {
    Unit = {
      Description = "Record the focused monitor";
      PartOf = [ "graphical-session.target" ];
      After = [ "graphical-session.target" ];
      Requisite = [ "graphical-session.target" ];
    };
    Service = {
      Type = "exec";
      ExecStart = lib.getExe (
        pkgs.writeShellApplication {
          name = "screen-record-start";
          runtimeInputs = with pkgs; [
            coreutils
            hyprland
            jq
            gpu-screen-recorder
          ];
          text = ''
            ${commandHelp "screen-record-start" "Record the focused monitor until interrupted. Use screen-record to toggle recording."}
            mkdir -p ${lib.escapeShellArg recordingDirectory}
            monitor=$(hyprctl monitors -j | jq -er '.[] | select(.focused) | .name')
            filename=${lib.escapeShellArg recordingDirectory}/recording-$(date +%Y-%m-%d_%H-%M-%S-%3N).mp4
            exec gpu-screen-recorder -w "$monitor" -k h264 -f 60 -fm cfr \
              -fallback-cpu-encoding yes -o "$filename"
          '';
        }
      );
      ExecStartPost = updateRecordingIndicator;
      ExecStopPost = [
        updateRecordingIndicator
        (pkgs.writeShellScript "screen-record-notify" ''
          ${commandHelp "screen-record-notify" "Send a desktop notification with the recording service result."}
          if [ "$SERVICE_RESULT" = success ]; then
            ${pkgs.libnotify}/bin/notify-send --app-name="Screen recording" \
              "Recording saved" ${lib.escapeShellArg recordingDirectory}
          else
            ${pkgs.libnotify}/bin/notify-send --app-name="Screen recording" --urgency=critical \
              "Screen recording failed" "See journalctl --user -u screen-record.service for details."
          fi
        '')
      ];
      KillSignal = "SIGINT";
      KillMode = "mixed";
      TimeoutStopSec = 15;
      UMask = "0077";
    };
  };

  xdg.configFile."uwsm/env".source =
    "${config.home.sessionVariablesPackage}/etc/profile.d/hm-session-vars.sh";

  xdg.userDirs = {
    enable = true;
    createDirectories = true;
    projects = "${config.home.homeDirectory}/projects";
  };

  services.hyprpolkitagent.enable = true;
  programs.hyprlock = {
    enable = true;
    settings = {
      general.hide_cursor = true;
      background = [
        {
          path = "$HYPRLOCK_WALLPAPER";
          color = "rgb(${lib.removePrefix "#" palette.crust.hex})";
        }
      ];
      input-field = [
        {
          size = "640, 80";
          position = "0, -120";
          outline_thickness = 0;
          inner_color = "rgba(00000000)";
          check_color = "rgba(00000000)";
          fail_color = "rgba(00000000)";
          font_color = "rgb(${lib.removePrefix "#" accent.hex})";
          font_family = font.name;
          dots_size = 0.7;
          dots_spacing = 0.3;
          placeholder_text = "";
          fail_text = ''<span foreground="${palette.red.hex}" size="57pt">!</span>'';
          fade_on_empty = false;
        }
      ];
    };
  };
  services.hypridle = {
    enable = true;
    settings.general = {
      lock_cmd = "${pkgs.procps}/bin/pidof hyprlock || ${pkgs.uwsm}/bin/uwsm-app -s s -- ${lib.getExe lock}";
      on_lock_cmd = "${pkgs.systemd}/bin/systemctl --user restart lock-screen-off.timer";
      on_unlock_cmd = "${pkgs.systemd}/bin/systemctl --user stop lock-screen-off.timer lock-screen-off.service";
      before_sleep_cmd = "${pkgs.systemd}/bin/loginctl lock-session";
      after_sleep_cmd = "hyprctl dispatch 'hl.dsp.dpms({ action = \"enable\" })'";
      inhibit_sleep = 3;
    };
    settings.listener = [
      {
        timeout = 1200;
        on-timeout = "${pkgs.systemd}/bin/loginctl lock-session";
      }
    ];
  };
  systemd.user.timers.lock-screen-off = {
    Unit = {
      Description = "Turn off the display one hour after locking";
      PartOf = [ "graphical-session.target" ];
    };
    Timer = {
      OnActiveSec = "1h";
      AccuracySec = "1s";
    };
  };
  systemd.user.services.lock-screen-off = {
    Unit = {
      Description = "Turn off the locked display";
      PartOf = [ "graphical-session.target" ];
    };
    Service = {
      Type = "oneshot";
      ExecCondition = "${pkgs.procps}/bin/pidof hyprlock";
      ExecStart = "${pkgs.hyprland}/bin/hyprctl dispatch 'hl.dsp.dpms({ action = \"disable\" })'";
    };
  };
  services.wl-clip-persist.enable = true;
  services.cliphist = {
    enable = true;
    extraOptions = [
      "-max-items"
      "500"
      "-max-dedupe-search"
      "500"
    ];
  };
  systemd.user.services.cliphist.Service.UMask = "0077";
  systemd.user.services.cliphist-images.Service.UMask = "0077";
  wayland.windowManager.hyprland = {
    enable = true;
    package = null;
    portalPackage = null;
    systemd.enable = false;
    xdph.settings.screencopy.allow_token_by_default = false;
    extraConfig =
      lib.replaceStrings
        [ "@appScope@" "@gapplication@" "@ghosttyNewWindowArgs@" ]
        [
          appScope
          (lib.getExe' pkgs.glib "gapplication")
          (lib.escapeShellArg (builtins.toJSON [ "--working-directory=${config.home.homeDirectory}" ]))
        ]
        (builtins.readFile ./hyprland.lua);
  };
}
