{ lib, pkgs, ... }:

{
  home.stateVersion = "26.05";

  services.hypridle.settings.general.ignore_wayland_inhibit = true;

  systemd.user.services = lib.genAttrs [ "grok-bot" "slack" "t3code" ] (_: {
    Service.Environment = [ "LD_LIBRARY_PATH=${lib.makeLibraryPath [ pkgs.libva ]}" ];
  });

  programs.btop = {
    package = pkgs.btop-rocm;
    settings.shown_boxes = "cpu gpu0 mem net proc";
  };
}
