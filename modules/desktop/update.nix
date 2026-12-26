{
  commandHelp,
  config,
  lib,
  pkgs,
  ...
}:

let
  bin = "${config.home-manager.users.david.home.path}/bin";
  notifyUpgradeFailure = pkgs.writeShellScript "notify-upgrade-failure" ''
    ${commandHelp "notify-upgrade-failure INVOCATION_ID" "Offer to diagnose a failed NixOS upgrade in T3 Code."}
    action=$(${pkgs.libnotify}/bin/notify-send -u critical -A 'default=Diagnose in T3 Code' \
      "NixOS update failed" "Click to diagnose in T3 Code.")
    [[ $action == default ]] || exit 0

    log="journalctl -u nixos-upgrade.service --invocation=$1 --no-pager"
    ${bin}/open-t3-project /etc/nixos
    exec ${bin}/t3 thread start --local --title "NixOS upgrade failed on ${config.networking.hostName}" \
      /etc/nixos "Read AGENTS.md and run $log. Check git status and explain why the upgrade failed. Suggest a fix. Keep logs private. Do not edit files, run updates or resolve conflicts."
  '';
in
{
  system.autoUpgrade.dates = "03,09,15,21:15";
  # OnBootSec also covers missed calendar runs, including repeated boots.
  systemd.timers.nixos-upgrade.timerConfig.OnBootSec = "90s";
  systemd.services.nixos-upgrade = {
    # Wait for Wi-Fi in the background, before taking the deployment lock.
    serviceConfig.ExecCondition = "${pkgs.networkmanager}/bin/nm-online --quiet --timeout=120";
    onFailure = [ "nixos-upgrade-notify.service" ];
    # Send at most one restart reminder per generation.
    script = lib.mkAfter ''
      if [[ /run/current-system -ef /run/nixos-upgrade-notified ]]; then exit 0; fi
      for file in kernel kernel-modules initrd; do
        if [[ ! /run/booted-system/$file -ef /run/current-system/$file ]]; then
          ${pkgs.util-linux}/bin/runuser -u david -- env XDG_RUNTIME_DIR="/run/user/$(id -u david)" \
            timeout 5 ${pkgs.libnotify}/bin/notify-send "NixOS updated" \
              "Restart when convenient to finish applying the update." && \
            ln -sfn "$(readlink -e /run/current-system)" /run/nixos-upgrade-notified
          break
        fi
      done
    '';
  };

  systemd.services.nixos-upgrade-notify = {
    description = "Offer to diagnose a failed NixOS upgrade";
    serviceConfig = {
      Type = "oneshot";
      User = "david";
    };
    script = ''
      ${commandHelp "nixos-upgrade-notify" "Send an upgrade failure notification to the active desktop."}
      export XDG_RUNTIME_DIR="/run/user/$(id -u)"
      export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
      if systemctl --user is-active --quiet graphical-session.target; then
        systemd-run --user --collect --property=PartOf=graphical-session.target \
          --expand-environment=no ${notifyUpgradeFailure} "''${MONITOR_INVOCATION_ID:-0}"
      fi
    '';
  };
}
