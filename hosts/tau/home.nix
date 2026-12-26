{ pkgs, ... }:

{
  imports = [ ./personal-sync.nix ];

  home.packages = [ pkgs.rclone ];

  programs.t3code.server = {
    enable = true;
    extraArgs = [ "--tailscale-serve" ];
  };
}
