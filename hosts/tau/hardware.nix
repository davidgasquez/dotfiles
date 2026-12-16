{ inputs, ... }:

{
  imports = [ inputs.nixos-hardware.nixosModules.raspberry-pi-5 ];

  nixpkgs.hostPlatform = "aarch64-linux";

  boot.loader.generic-extlinux-compatible.configurationLimit = 10;
  boot.initrd.systemd.tpm2.enable = false;
  boot.kernelParams = [ "8250.nr_uarts=1" ];
  boot.kernel.sysctl = {
    "vm.dirty_background_bytes" = 16777216;
    "vm.dirty_bytes" = 67108864;
  };
  hardware.deviceTree.name = "broadcom/bcm2712-d-rpi-5-b.dtb";

  systemd.network.links."10-tau-lan" = {
    matchConfig.MACAddress = "88:a2:9e:a7:dc:92";
    linkConfig.Name = "end0";
  };

  fileSystems."/" = {
    device = "/dev/disk/by-label/NIXOS_SD";
    fsType = "ext4";
    options = [ "noatime" ];
  };

  fileSystems."/var/lib/nix-build" = {
    device = "none";
    fsType = "tmpfs";
    options = [
      "mode=0755"
      # T3's pnpm dependency fetch alone can exceed 6 GiB on a cache miss.
      "size=12G"
    ];
  };
}
