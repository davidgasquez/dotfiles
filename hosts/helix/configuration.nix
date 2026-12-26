{ lib, ... }:

let
  lanPath = "pci-0000:24:00.0";
in
{
  imports = [
    ./hardware-configuration.nix
    ./audio.nix
    ./streaming.nix
    ../../modules/desktop
  ];

  hardware.amdgpu.initrd.enable = true;
  boot.initrd.luks.devices."helix-root" = {
    allowDiscards = true;
    bypassWorkqueues = true;
    crypttabExtraOpts = [ "tpm2-device=auto" ];
  };
  boot.loader.timeout = 5;
  boot.loader.limine = {
    style.interface.resolution = "3440x1440";
    extraEntries = ''
      /Windows
        protocol: efi
        path: boot():/EFI/Microsoft/Boot/bootmgfw.efi
    '';
  };

  fileSystems = {
    "/".options = [ "noatime" ];
    # Override the generated ESP masks on this host only. Zephyr uses Disko's umask.
    "/boot".options = lib.mkForce [
      "fmask=0077"
      "dmask=0077"
    ];

    "/mnt/sandbox" = {
      device = "/dev/disk/by-uuid/2DC244C63A30DA61";
      fsType = "ntfs3";
      options = [
        "uid=1000"
        "gid=100"
        "umask=0022"
        "windows_names"
        "nofail"
      ];
    };
  };

  networking.hostName = "helix";

  networking.networkmanager = {
    connectionConfig."ipv4.dad-timeout" = 200;
    ensureProfiles.profiles.helix-lan = {
      connection = {
        id = "helix-lan";
        uuid = "ca87566a-9356-45f2-8098-34bf8c9896b2";
        type = "ethernet";
      };
      match.path = lanPath;
      ipv4 = {
        method = "auto";
        dhcp-client-id = "mac";
      };
      ipv6.method = "auto";
    };
  };

  systemd.network.links."10-helix-lan" = {
    matchConfig.Path = lanPath;
    linkConfig = {
      NamePolicy = "keep kernel database onboard slot path";
      WakeOnLan = "magic";
      LargeReceiveOffload = false;
    };
  };

  home-manager.users.david.imports = [ ./home.nix ];

  system.stateVersion = "26.05";
}
