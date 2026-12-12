{
  imports = [
    ../../modules/agents
    ./hardware.nix
  ];

  networking.hostName = "tau";
  networking.nameservers = [
    "1.1.1.1"
    "1.0.0.1"
  ];
  networking.resolvconf.extraConfig = "allow_keys=static";
  documentation.enable = false;
  fonts.fontconfig.enable = false;
  system.stateVersion = "26.11";
  home-manager.users.david.imports = [ ./home.nix ];

  systemd.oomd = {
    enableSystemSlice = true;
    enableUserSlices = true;
  };

  security.sudo.wheelNeedsPassword = false;

  users.mutableUsers = false;
  users.users.david = {
    hashedPassword = "!";
    openssh.authorizedKeys.keys = [
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIP/Zjl7ztFYGhOvvXaHxjzdDQUCtMUjouh5SJM4z8UlT"
    ];
  };

  services.openssh = {
    enable = true;
    openFirewall = false;
    settings = {
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "no";
    };
  };
  networking.firewall.interfaces.end0.allowedTCPPorts = [ 22 ];

  services.tailscale = {
    openFirewall = true;
    extraSetFlags = [ "--accept-dns=false" ];
  };

  nix.settings = {
    http2 = false;
    max-substitution-jobs = 4;
    http-connections = 8;
    build-dir = "/var/lib/nix-build";
    min-free = "4G";
    max-free = "8G";
  };

  nix.gc.options = "--delete-older-than 7d";
  nix.optimise.dates = [ "Thu 02:00" ];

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
    MaxRetentionSec = "7day";
  };
}
