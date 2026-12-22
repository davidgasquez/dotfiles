{ lib, pkgs, ... }:

{
  home.stateVersion = "26.05";

  services.hypridle.settings.general.ignore_wayland_inhibit = true;

  systemd.user.services =
    lib.genAttrs [ "grok-bot" "slack" "t3code" ] (_: {
      Service.Environment = [ "LD_LIBRARY_PATH=${lib.makeLibraryPath [ pkgs.libva ]}" ];
    })
    // {
      # Serve in the foreground so the proxy goes away when Roam stops.
      pi-roam-serve = {
        Unit = {
          Description = "Serve Pi Roam privately over Tailscale";
          After = [ "pi-roam.service" ];
          PartOf = [
            "pi-roam.service"
            "graphical-session.target"
          ];
        };
        Install.WantedBy = [ "pi-roam.service" ];
        Service = {
          ExecStart = "${lib.getExe pkgs.tailscale} serve --https=443 http://127.0.0.1:8799";
          Restart = "always";
          RestartSec = 5;
          StandardOutput = "null";
        };
      };
    };

  programs.btop = {
    package = pkgs.btop-rocm;
    settings.shown_boxes = "cpu gpu0 mem net proc";
  };
}
