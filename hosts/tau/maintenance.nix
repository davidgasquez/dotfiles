{ lib, ... }:

{
  nix.settings = {
    http2 = false;
    max-substitution-jobs = 4;
    http-connections = 8;
    build-dir = "/var/tmp/nix-build";
    min-free = lib.mkForce "4G";
    max-free = lib.mkForce "8G";
  };

  nix.gc.options = lib.mkForce "--delete-older-than 14d";
  nix.optimise.dates = lib.mkForce [ "Thu 02:00" ];

  system.autoUpgrade = {
    dates = "03:00";
    persistent = false;
    randomizedDelaySec = "15min";
    allowReboot = true;
    rebootWindow = {
      lower = "02:00";
      upper = "05:00";
    };
  };

  services.journald.settings.Journal = {
    SystemMaxUse = "100M";
    RuntimeMaxUse = "100M";
    MaxRetentionSec = "7day";
  };
}
