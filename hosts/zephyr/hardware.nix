{ inputs, ... }:

{
  imports = [ inputs.nixos-hardware.nixosModules.asus-zephyrus-ga402 ];

  nixpkgs.hostPlatform = "x86_64-linux";
  hardware.enableRedistributableFirmware = true;
  boot.initrd.availableKernelModules = [
    "usb_storage"
    "sdhci_pci"
  ];
  boot.kernelModules = [ "kvm-amd" ];
}
