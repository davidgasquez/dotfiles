{
  config,
  flakePackages,
  inputs,
  lib,
  llmAgents,
  osConfig,
  pkgs,
  ...
}:

let
  inherit (llmAgents) chatgpt;
  grokBot = llmAgents.grok-bot;
  t3code = config.programs.t3code.package;
  chrome = "${config.programs.google-chrome.finalPackage}/bin/google-chrome-stable";
  chromeVaapi =
    if osConfig.networking.hostName == "helix" then pkgs.callPackage ./chrome-vaapi { } else null;

  # Give Wi-Fi a chance to connect at login, then let the apps handle offline mode.
  waitForNetwork = "-${pkgs.networkmanager}/bin/nm-online --quiet --timeout=10";
  backgroundApps = {
    grok-bot = {
      name = "Grok Bot";
      exec = lib.getExe grokBot;
    };
    t3code = {
      name = "T3 Code";
      exec = lib.getExe' t3code "t3code-desktop";
    };
    # Separate from t3code.service: opening a project can start it again after login.
    t3code-login = {
      name = "T3 Code login";
      exec = lib.getExe hideT3AtLogin;
      after = [ "t3code.service" ];
      service.Type = "oneshot";
    };
    chrome-background = {
      name = "Google Chrome";
      exec = "${chrome} --no-startup-window";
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
      service.ExecStartPre = waitForNetwork;
    };
  };

  parkedAppLauncher =
    {
      name,
      workspace,
      service ? workspace,
    }:
    pkgs.writeScriptBin name ''
      #!${pkgs.zsh}/bin/zsh -ef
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
  # Electron registers a tray item per process. Only rely on it when a host
  # is present: without one, closing T3 quits the app.
  t3TrayItem = ''
    trayItem() {
      busctl --user --timeout=1s --json=short get-property \
        org.kde.StatusNotifierWatcher /StatusNotifierWatcher org.kde.StatusNotifierWatcher \
        IsStatusNotifierHostRegistered RegisteredStatusNotifierItems 2>/dev/null |
        jq -ser --arg pid "$1" '
          select(.[0].data == true) | first(.[1].data[]
            | select(startswith("org.freedesktop.StatusNotifierItem-\($pid)-")) | split("/")[0])
        '
    }
  '';
  t3DesktopTools = with pkgs; [
    coreutils
    hyprland
    jq
    systemd
  ];
  hideT3AtLogin = pkgs.writeShellApplication {
    name = "hide-t3-at-login";
    runtimeInputs = t3DesktopTools;
    text = ''
      ${t3TrayItem}
      pid=$(systemctl --user show t3code.service --property=MainPID --value)
      [[ $pid =~ ^[1-9][0-9]*$ ]] || exit 0
      while (( SECONDS < 30 )); do
        kill -0 "$pid" 2>/dev/null || exit 0
        if trayItem "$pid" >/dev/null && hyprctl -q eval "hide_t3_at_login($pid)"; then
          exit 0
        fi
        sleep 0.2
      done
      echo 'T3 Code window or tray not ready; leaving it visible.' >&2
    '';
  };
  showT3 = pkgs.writeScriptBin "t3code-show" ''
    #!${pkgs.zsh}/bin/zsh -ef
    # Electron owns t3code:// URLs. A tray wake alone would lose the link.
    if (( $# )) && [[ $1 != --new-thread ]]; then
      exec ${backgroundApps.t3code.exec} "$@"
    fi
    PATH="${lib.makeBinPath t3DesktopTools}:$PATH"
    ${t3TrayItem}
    new=false
    if [[ ''${1:-} == --new-thread ]]; then new=true; fi
    # Use Hyprland's command socket alongside its event socket: starting
    # hyprctl twice would add ~20 ms to a tray wake.
    zmodload zsh/net/socket
    zmodload zsh/system
    hypr="$XDG_RUNTIME_DIR/hypr/$HYPRLAND_INSTANCE_SIGNATURE"
    show() {
      local fd reply
      zsocket "$hypr/.socket.sock" || exit 1
      fd=$REPLY
      syswrite -o "$fd" "/eval assert(show_t3($new))" || exit 1
      sysread -i "$fd" -t 5 reply || exit 1
      exec {fd}>&-
      [[ $reply == ok ]]
    }

    # Don't activate the tray twice on rapid reopens. Subscribe before checking.
    exec 9>"$XDG_RUNTIME_DIR/t3code-show.lock"
    ${pkgs.util-linux}/bin/flock -w 15 9
    zsocket "$hypr/.socket2.sock"
    events=$REPLY
    if show; then exit 0; fi
    pid=$(systemctl --user show t3code.service --property=MainPID --value)
    if [[ $pid == 0 ]]; then
      systemctl --user start t3code.service
    elif ! item=$(trayItem "$pid") || ! busctl --user --timeout=1s call "$item" \
        /StatusNotifierItem org.kde.StatusNotifierItem Activate ii 0 0; then
      hyprctl -q eval 'hl.dispatch(hl.dsp.exec_cmd("uwsm-app -- ${backgroundApps.t3code.exec}"))'
    fi
    while (( SECONDS < 15 )) && IFS= read -r -u "$events" -t $((15 - SECONDS)) event; do
      if [[ $event == 'openwindow>>'* ]] && show; then exit 0; fi
    done
    echo 'T3 Code window not ready.' >&2
    exit 1
  '';
  openT3Project = pkgs.writeShellApplication {
    name = "open-t3-project";
    runtimeInputs = with pkgs; [
      coreutils
      hyprland
      systemd
    ];
    text = ''
      systemctl --user stop t3code-login.service
      # `t3 app` reveals a hidden window. On cold start, wait for the control
      # socket, not a mapped window. Never retry a rejected project request.
      started=false
      # Let Node load the system roots once instead of T3 re-parsing each certificate.
      until result=$(NODE_USE_SYSTEM_CA=1 ${t3code}/bin/t3 app "$@" 2>&1); do
        if [[ $result != *DesktopAppUnreachableError* || $SECONDS -ge 15 ]]; then
          echo "$result" >&2
          exit 1
        fi
        if ! $started; then
          systemctl --user start t3code.service
          started=true
        fi
        sleep 0.25
      done
      # Electron reveals the window but cannot bring it across workspaces on Wayland.
      hyprctl -q eval 'show_t3(false)' || true
      echo "$result"
    '';
  };
  chromeWarm = pkgs.writeText "chrome-warm.json" (
    builtins.toJSON {
      external_crx = ./chrome-warm/extension.crx;
      external_version = (lib.importJSON ./chrome-warm/manifest.json).version;
    }
  );
in
{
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
    showT3
    openT3Project
    file-roller
    xfce4-settings
  ];

  programs.t3code = {
    userSettings = {
      defaultTheme = "catppuccin-frappe";
      speechModelId = "handy-computer/parakeet-ultra-gguf";
    };
    clientSettings = {
      keepRunningInTray = true;
      glassOpacity = 100;
      mathRenderingEnabled = true;
      threadDetailsItems.context = true;
      boringSidebarEnabled = true;
      boringSidebarMultilineRows = false;
      threadPopoutWindowsEnabled = true;
      sidebarRowLayout = {
        top = [
          "projectIcon"
          "projectName"
          "spacer"
          "time"
        ];
        middle = [
          "title:wrap"
          "spacer"
        ];
        bottom = [
          "environment:wide"
          "terminals"
          "subagents"
          "pullRequest"
          "issues"
          "agents"
        ];
        hidden = [ "branch:wide" ];
        keep = [ ];
      };
      notificationMode = "notifications-and-sound";
      notificationsOnlyWhenNeeded = true;
      inAppNotificationsEnabled = true;
      browserSearchEngine = "brave";
      pullRequestLinksOpenInApp = false;
    };
    themes.catppuccin-frappe = pkgs.fetchurl {
      url = "https://raw.githubusercontent.com/SunkenInTime/t3-themes/81470c594bb9f7c7337fb2de98fb361eb100e444/themes/catppuccin-frappe.json";
      hash = "sha256-KVoP7WKOrkRLxKVx/afTSoXQXY2BLpJRpAD89b3paLk=";
    };
    keybindings = [
      {
        key = "ctrl+tab";
        command = "thread.next";
      }
      {
        key = "ctrl+shift+tab";
        command = "thread.previous";
      }
    ];
  };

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
  programs.google-chrome = {
    enable = true;
    package = pkgs.google-chrome.overrideAttrs (previous: {
      # makeWrapper emits shell code per path, even for nonexistent lib64 and bin directories.
      preInstall = (previous.preInstall or "") + ''
        for var in rpath binpath; do
          IFS=: read -ra dirs <<< "''${!var}"
          unset "$var"
          for dir in "''${dirs[@]}"; do addToSearchPath "$var" "$dir"; done
        done
      '';
      postInstall =
        (previous.postInstall or "")
        + ''
          install -Dm644 ${chromeWarm} \
            $out/share/google/chrome/extensions/hldjjbpflihgcbcpfdnegkclidfmndfj.json
        ''
        + lib.optionalString (chromeVaapi != null) ''
          wrapProgram "$out/bin/google-chrome-stable" --set LIBVA_DRIVERS_PATH ${chromeVaapi}/lib/dri
        '';
    });
    commandLineArgs = [
      "--disable-features=WebUIOmniboxDynamicAiModeButton"
      # Chrome uses the last --enable-features, including nixpkgs' Wayland flag.
      # Enable WebGPU on AMD while keeping GL for hardware video decoding.
      "--enable-features=WaylandWindowDecorations,AcceleratedVideoEncoder,ForceEnableWebGpuInterop"
    ];
  };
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

  xdg.desktopEntries.t3code = {
    name = "T3 Code";
    exec = "${lib.getExe showT3} %U";
    icon = "t3code";
    comment = "Control surface for coding agents";
    categories = [ "Development" ];
    mimeType = [ "x-scheme-handler/t3code" ];
    settings.StartupWMClass = "com.t3tools.T3Code";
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
      "text/html" = "google-chrome.desktop";
      "application/xhtml+xml" = "google-chrome.desktop";
      "video/mp4" = "mpv.desktop";
      "video/webm" = "mpv.desktop";
      "video/x-matroska" = "mpv.desktop";
      "x-scheme-handler/grokbot" = "grok-bot.desktop";
      "x-scheme-handler/http" = "google-chrome.desktop";
      "x-scheme-handler/https" = "google-chrome.desktop";
      "x-scheme-handler/mailto" = "google-chrome.desktop";
      "x-scheme-handler/sand" = "grok-bot.desktop";
      "x-scheme-handler/t3code" = "t3code.desktop";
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
    // (app.service or { });
  }) backgroundApps;

  xdg.dataFile."icons/hicolor/32x32/apps/chatgpt.png".source =
    pkgs.runCommand "chatgpt-icon.png" { nativeBuildInputs = [ pkgs.imagemagick ]; }
      ''
        magick ${chatgpt}/share/pixmaps/chatgpt.png -resize 32x32 "$out"
      '';

}
