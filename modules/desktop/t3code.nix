{
  commandHelp,
  config,
  lib,
  pkgs,
  ...
}:

let
  t3code = config.programs.t3code.package;
  t3Desktop = lib.getExe' t3code "t3code-desktop";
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
      ${commandHelp "hide-t3-at-login" "Hide T3 Code after its tray icon appears at login."}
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
    ${commandHelp "t3code-show [--new-thread | URL...]" "Show T3 Code, start a new thread without a project, or open a T3 Code link."}
    # Electron owns t3code:// URLs. A tray wake alone would lose the link.
    if (( $# )) && [[ $1 != --new-thread ]]; then
      exec ${t3Desktop} "$@"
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
      hyprctl -q eval 'hl.dispatch(hl.dsp.exec_cmd("uwsm-app -- ${t3Desktop}"))'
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
      ${commandHelp "open-t3-project [FLAGS] [PATH]" "Open a project in T3 Code. Defaults to the current directory. See t3 app --help for flags."}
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
in
{
  home.packages = [
    showT3
    openT3Project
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

  xdg.mimeApps.defaultApplications."x-scheme-handler/t3code" = "t3code.desktop";

  _module.args.t3BackgroundApps = {
    t3code = {
      name = "T3 Code";
      exec = t3Desktop;
      needsLibva = true;
    };
    # Separate from t3code.service: opening a project can start it again after login.
    t3code-login = {
      name = "T3 Code login";
      exec = lib.getExe hideT3AtLogin;
      after = [ "t3code.service" ];
      service.Type = "oneshot";
    };
  };
}
