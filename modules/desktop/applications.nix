{
  commandHelp,
  config,
  flakePackages,
  inputs,
  lib,
  llmAgents,
  pkgs,
  t3BackgroundApps,
  ...
}:

let
  inherit (llmAgents) chatgpt;
  grokBot = llmAgents.grok-bot;
  chrome = "${config.programs.google-chrome.finalPackage}/bin/google-chrome-stable";

  # Give Wi-Fi a chance to connect at login, then let the apps handle offline mode.
  waitForNetwork = "-${pkgs.networkmanager}/bin/nm-online --quiet --timeout=10";
  backgroundApps = {
    chrome-background = {
      name = "Google Chrome";
      exec = "${chrome} --no-startup-window";
    };
    grok-bot = {
      name = "Grok Bot";
      exec = lib.getExe grokBot;
      needsLibva = true;
      service.KillMode = "mixed";
    };
    todoist = {
      name = "Todoist";
      exec = "${chrome} --app=https://app.todoist.com/app/today";
      after = [ "chrome-background.service" ];
      service.ExecStartPre = waitForNetwork;
    };
    spotify = {
      name = "Spotify";
      exec = "${pkgs.spotify}/bin/spotify";
      service.ExecStartPre = waitForNetwork;
    };
    slack = {
      name = "Slack";
      exec = "${pkgs.slack}/bin/slack --startup";
      needsLibva = true;
      service.ExecStartPre = waitForNetwork;
    };
  }
  // t3BackgroundApps;

  parkedAppLauncher =
    {
      name,
      workspace,
      service ? workspace,
    }:
    pkgs.writeScriptBin name ''
      #!${pkgs.zsh}/bin/zsh -ef
      ${commandHelp "${name} [URL...]" "Show ${backgroundApps.${service}.name} on this workspace and forward any URLs."}
      show() {
        ${pkgs.hyprland}/bin/hyprctl -q eval 'show_parked_app("${workspace}")'
      }

      # Subscribe before checking so a window opening during login can't be missed.
      zmodload zsh/net/socket
      zsocket "$XDG_RUNTIME_DIR/hypr/$HYPRLAND_INSTANCE_SIGNATURE/.socket2.sock"
      events=$REPLY
      if ! show; then
        ${pkgs.systemd}/bin/systemctl --user start ${service}.service
        while true; do
          if (( SECONDS >= 30 )) || ! IFS= read -r -u "$events" -t $((30 - SECONDS)) event; then
            echo 'Window did not appear; check journalctl --user -u ${service}.service.' >&2
            exit 1
          fi
          [[ $event == 'openwindow>>'* ]] && show && break
        done
      fi
      exec {events}>&-
      if (( $# )); then
        exec ${backgroundApps.${service}.exec} "$@"
      fi
    '';
  grokBotLauncher = parkedAppLauncher {
    name = "grok-bot-show";
    workspace = "grok";
    service = "grok-bot";
  };
  todoistLauncher = parkedAppLauncher {
    name = "todoist-show";
    workspace = "todoist";
  };
in
{
  imports = [
    ./chrome.nix
    ./t3code.nix
  ];

  home.sessionVariables = {
    GOG_KEYRING_SERVICE_NAME = "Default_Keyring";
    NIXOS_OZONE_WL = "1";
    PROTON_PASS_LINUX_KEYRING = "dbus";
  };
  home.packages = with pkgs; [
    chatgpt
    flakePackages.gogcli
    flakePackages.wacli
    grokBot
    inputs.hypruse.packages.${pkgs.stdenv.hostPlatform.system}.default
    proton-pass-cli
    discord
    seahorse
    signal-desktop
    spotify
    slack
    flakePackages.slacrawl
    file-roller
    xfce4-settings
  ];

  programs.ghostty = {
    enable = true;
    settings = {
      async-backend = "epoll";
      gtk-single-instance = true;
      linux-cgroup = "never";
      quit-after-last-window-closed = false;
      confirm-close-surface = false;
      window-padding-x = 10;
      window-padding-y = 5;
      window-decoration = "none";
      resize-overlay = "never";
      copy-on-select = "clipboard";
      app-notifications = "no-clipboard-copy";
      keybind = [ "ctrl+enter=unbind" ];
    };
  };
  xdg.configFile."systemd/user/app-com.mitchellh.ghostty.service.d/session.conf".text = ''
    [Unit]
    PartOf=graphical-session.target
  '';
  xdg.configFile."xfce4/helpers.rc".text = ''
    TerminalEmulator=ghostty
  '';
  xdg.dataFile."xfce4/helpers/ghostty.desktop".text = ''
    [Desktop Entry]
    Version=1.0
    Type=X-XFCE-Helper
    Name=Ghostty
    Icon=com.mitchellh.ghostty
    StartupNotify=false
    X-XFCE-Category=TerminalEmulator
    X-XFCE-Commands=${lib.getExe config.programs.ghostty.package} +new-window;
    X-XFCE-CommandsWithParameter=${lib.getExe config.programs.ghostty.package} +new-window -e %s;
  '';
  # UWSM also runs XDG autostart. Let NixOS's nm-applet --indicator unit own it.
  xdg.configFile."autostart/nm-applet.desktop".text = ''
    [Desktop Entry]
    Hidden=true
  '';
  xdg.desktopEntries.grok-bot = {
    name = "Grok Bot";
    exec = "${lib.getExe grokBotLauncher} %U";
    icon = "grok-bot";
    categories = [ "Development" ];
    mimeType = [
      "x-scheme-handler/grokbot"
      "x-scheme-handler/sand"
    ];
    settings.StartupWMClass = "grok-bot";
  };

  xdg.desktopEntries.todoist = {
    name = "Todoist";
    exec = lib.getExe todoistLauncher;
    icon = "todoist";
    categories = [ "Office" ];
  };
  xdg.desktopEntries.whatsapp = {
    name = "WhatsApp";
    exec = "${chrome} --app=https://web.whatsapp.com/";
    icon = "whatsapp";
    categories = [
      "Network"
      "InstantMessaging"
    ];
  };
  programs.mangohud = {
    enable = true;
    settings = {
      fps_only = true;
      position = "top-right";
      font_size = 18;
      background_alpha = 0.2;
    };
  };
  programs.mpv = {
    enable = true;
    config.hwdec = "auto";
  };

  xdg.mimeApps = {
    enable = true;
    associations.added."text/csv" = "dev.zed.Zed.desktop";
    defaultApplications = {
      "inode/directory" = "thunar.desktop";
      "text/csv" = "dev.zed.Zed.desktop";
      "video/mp4" = "mpv.desktop";
      "video/webm" = "mpv.desktop";
      "video/x-matroska" = "mpv.desktop";
      "x-scheme-handler/grokbot" = "grok-bot.desktop";
      "x-scheme-handler/sand" = "grok-bot.desktop";
    };
  };
  # Start apps once at login. Home Manager starts inactive WantedBy units on
  # every switch, including Todoist after it hands its window off to Chrome.
  xdg.configFile."systemd/user/graphical-session.target.d/background-apps.conf".text = ''
    [Unit]
    Wants=${
      lib.concatStringsSep " " (
        [ "app-com.mitchellh.ghostty.service" ]
        ++ lib.mapAttrsToList (name: _: "${name}.service") backgroundApps
      )
    }
  '';
  systemd.user.services = lib.mapAttrs (_: app: {
    Unit = {
      Description = "${app.name} background mode";
      X-SwitchMethod = "keep-old";
      PartOf = [ "graphical-session.target" ];
      After = [ "graphical-session.target" ] ++ (app.after or [ ]);
      Requisite = [ "graphical-session.target" ];
    };
    Service = {
      Type = "exec";
      ExecStart = app.exec;
    }
    // lib.optionalAttrs (app.needsLibva or false) {
      Environment = [ "LD_LIBRARY_PATH=${lib.makeLibraryPath [ pkgs.libva ]}" ];
    }
    // (app.service or { });
  }) backgroundApps;

  xdg.dataFile."icons/hicolor/32x32/apps/chatgpt.png".source =
    pkgs.runCommand "chatgpt-icon.png" { nativeBuildInputs = [ pkgs.imagemagick ]; }
      ''
        magick ${chatgpt}/share/pixmaps/chatgpt.png -resize 32x32 "$out"
      '';
}
