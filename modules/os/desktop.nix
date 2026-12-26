{
  config,
  pkgs,
  ...
}:

let
  bin = "${config.home-manager.users.david.home.path}/bin";
  notifyUpgradeFailure = pkgs.writeShellScript "notify-upgrade-failure" ''
    if [ "$(${pkgs.libnotify}/bin/notify-send -u critical -A 'default=Open in T3 Code' \
      "NixOS update failed" "$1")" = default ]; then
      exec ${bin}/open-t3-project /etc/nixos
    fi
  '';
in
{
  # OnBootSec also covers missed calendar runs, including repeated boots.
  system.autoUpgrade = {
    dates = "03,09,15,21:15";
    persistent = false;
  };
  systemd.timers.nixos-upgrade.timerConfig.OnBootSec = "90s";
  systemd.services.nixos-upgrade = {
    # Wait for Wi-Fi in the background, before taking the deployment lock.
    serviceConfig.ExecCondition = "${pkgs.networkmanager}/bin/nm-online --quiet --timeout=21600";
    serviceConfig.RuntimeDirectoryPreserve = "yes";
    onFailure = [ "nixos-upgrade-notify.service" ];
    # ExecStartPost only runs after a successful oneshot. A failed switch
    # can leave both system links updated, so they alone aren't sufficient.
    postStart = ''
      if [[ -e "$RUNTIME_DIRECTORY/activated" ]]; then exit 0; fi
      ln -s "$(readlink -e "$RUNTIME_DIRECTORY/system")" "$RUNTIME_DIRECTORY/activated"
      for file in kernel kernel-modules initrd; do
        if [[ ! /run/booted-system/$file -ef /run/current-system/$file ]]; then
          ${pkgs.util-linux}/bin/runuser -u david -- env XDG_RUNTIME_DIR="/run/user/$(id -u david)" \
            timeout 5 ${pkgs.libnotify}/bin/notify-send "NixOS updated" \
              "Restart when convenient to finish applying the update." || true
          break
        fi
      done
    '';
  };

  systemd.services.nixos-upgrade-notify = {
    description = "Notify and diagnose a failed NixOS upgrade";
    serviceConfig = {
      Type = "oneshot";
      User = "david";
    };
    script = ''
      export XDG_RUNTIME_DIR="/run/user/$(id -u)"
      export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
      log="journalctl -u nixos-upgrade.service --invocation=''${MONITOR_INVOCATION_ID:-0} --no-pager"
      if ${bin}/t3 thread start --local --title "NixOS upgrade failed on ${config.networking.hostName}" \
        /etc/nixos \
        "The NixOS upgrade on ${config.networking.hostName} failed. Run os doctor, check coverage, then use os doctor updates and $log to identify the failed stage. Inspect modules/os/src/upgrade if needed. The build combines origin/main with local changes. Keep local reports private. Diagnose the failure and plan a fix. Do not change files, run updates or resolve conflicts." >/dev/null; then
        body="T3 Code is diagnosing it."
      else
        body="Check $log"
      fi
      if systemctl --user is-active --quiet graphical-session.target; then
        systemd-run --user --collect --property=PartOf=graphical-session.target \
          --expand-environment=no ${notifyUpgradeFailure} "$body"
      fi
    '';
  };
}
