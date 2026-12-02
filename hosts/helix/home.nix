{ pkgs, ... }:

{
  home.stateVersion = "26.05";

  programs.t3code.userSettings.storageCleanup = {
    worktreeAfterDays = 10;
    worktreeSettledAfterDays = 2;
    worktreeOnMerge = true;
    worktreeOnDelete = true;
    worktreeUnchanged = true;
    browserArtifactsAfterDays = 14;
    logsAfterDays = 14;
  };

  services.hypridle.settings.general.ignore_wayland_inhibit = true;

  programs.btop = {
    package = pkgs.btop.override { rocmSupport = true; };
    settings.shown_boxes = "cpu gpu0 mem net proc";
  };
}
