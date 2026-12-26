{ pkgs, ... }:

{
  imports = [ ./personal-sync.nix ];

  home.stateVersion = "26.11";
  home.packages = [ pkgs.rclone ];

  programs.t3code.server = {
    enable = true;
    extraArgs = [ "--tailscale-serve" ];
  };
}
