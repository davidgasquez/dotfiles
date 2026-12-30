{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:

let
  # Keep help ahead of locks, service changes and arguments forwarded to other programs.
  commandHelp = usage: description: ''
    for arg in "$@"; do
      case "$arg" in
        -h|--help)
          printf 'Usage: %s\n%s\n' ${lib.escapeShellArg usage} ${lib.escapeShellArg description}
          exit 0
          ;;
        --) break ;;
      esac
    done
  '';
in
{
  imports = [ ../modules/agents ];
  _module.args = { inherit commandHelp; };

  time.timeZone = "Europe/Madrid";

  zramSwap.enable = true;
  boot.kernelPackages = pkgs.linuxPackages_latest;
  boot.kernel.sysctl = {
    "vm.page-cluster" = 0;
    "vm.swappiness" = 180;
    "vm.watermark_boost_factor" = 0;
    "vm.watermark_scale_factor" = 125;
  };

  programs.zsh = {
    enable = true;
    enableGlobalCompInit = false;
    # Keep the SUSE fallback prompt without loading the theme framework before Starship.
    promptInit = ''
      PS1='%n@%m:%~/ > '
      PS2='> '
    '';
  };
  users.users.david = {
    isNormalUser = true;
    shell = pkgs.zsh;
    extraGroups = [ "wheel" ];
    linger = true;
  };

  security.sudo.extraRules = [
    {
      users = [ "david" ];
      runAs = "root";
      commands = [
        {
          command = "/run/current-system/sw/bin/nixos-rebuild";
          options = [ "NOPASSWD" ];
        }
      ];
    }
  ];

  # Let Avahi announce .local and resolved handle lookups alongside MagicDNS.
  services.resolved = {
    enable = true;
    settings.Resolve.MulticastDNS = "resolve";
  };
  services.avahi = {
    enable = true;
    settings.publish = {
      disable-publishing = false;
      publish-addresses = true;
    };
  };

  services.tailscale = {
    enable = true;
    extraSetFlags = [
      "--accept-dns"
      "--ssh"
      "--operator=david"
    ];
  };
  systemd.services.tailscaled-set = {
    wantedBy = [ "multi-user.target" ];
    serviceConfig.RemainAfterExit = true;
  };
  programs.ssh.extraConfig = ''
    Host helix tau zephyr
      User david
  '';

  nix.settings = {
    experimental-features = [
      "nix-command"
      "flakes"
    ];
    extra-substituters = [
      "https://cache.numtide.com"
      "https://limwa.cachix.org"
    ];
    extra-trusted-public-keys = [
      "niks3.numtide.com-1:DTx8wZduET09hRmMtKdQDxNNthLQETkc/yaX7M4qK0g="
      "limwa.cachix.org-1:W5n83EB/Sx7gd4XMc7hpSK6uDYzOd6ac8aMQ+Ye4i00="
    ];
    min-free = lib.mkDefault "2G";
    max-free = lib.mkDefault "5G";
  };
  nix.gc = {
    automatic = true;
    dates = "weekly";
    options = lib.mkDefault "--delete-older-than 30d";
  };
  nix.optimise = {
    automatic = true;
    dates = lib.mkDefault [ "weekly" ];
  };

  services.journald.settings.Journal = {
    SystemMaxUse = lib.mkDefault "500M";
    RuntimeMaxUse = lib.mkDefault "100M";
    MaxRetentionSec = lib.mkDefault "14day";
  };

  system.autoUpgrade = {
    enable = true;
    upgrade = false;
    persistent = false;
    # Use the same build for the comparison, boot and switch.
    flags = lib.mkForce [
      "--store-path"
      "/run/nixos-upgrade/candidate"
    ];
  };
  systemd.services.nixos-upgrade = {
    serviceConfig = {
      RuntimeDirectory = "nixos-upgrade";
      RuntimeDirectoryPreserve = "yes";
      Nice = 10;
      IOSchedulingClass = "idle";
    };
    # Share the lock with manual rebuilds through the end of the switch.
    script = lib.mkMerge [
      (lib.mkBefore ''
        ${commandHelp "nixos-upgrade" "Update and switch the NixOS configuration on this host."}
        exec 9</etc/nixos
        ${pkgs.util-linux}/bin/flock -n 9 || { echo "Another rebuild is running"; exit 0; }
        repo() {
          ${pkgs.util-linux}/bin/runuser -u david -- env HOME=${config.users.users.david.home} \
            GIT_TERMINAL_PROMPT=0 git -C /etc/nixos "$@"
        }
        branch=$(repo branch --show-current)
        if [[ $branch != main ]]; then
          echo "Skipping automatic upgrade outside main"
          exit 0
        fi
        repo fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
        repo merge --ff-only --no-autostash --no-overwrite-ignore origin/main

        # Nix snapshots tracked edits, including files marked with git add -N.
        cd "$RUNTIME_DIRECTORY"
        nix flake prefetch --out-link "$PWD/checkout" /etc/nixos
        if [[ ! checkout -ef source || ! -e candidate ]]; then
          rm -f source
          snapshot=$(readlink checkout)
          system=$(nix build --no-link --no-update-lock-file --print-out-paths \
            "path:$snapshot#nixosConfigurations.${config.networking.hostName}.config.system.build.toplevel")
          nix-store --realise --add-root "$PWD/candidate" "$system" >/dev/null
          ln -s "$snapshot" source
        fi

        ${lib.optionalString config.system.autoUpgrade.allowReboot ''
          # Tau must retry a pending reboot within its maintenance window.
          for file in kernel kernel-modules initrd; do
            [[ candidate/$file -ef /run/booted-system/$file ]] || touch pending
          done
        ''}
        # A failed switch can leave both links pointing at the new system.
        if [[ ! -e pending && candidate -ef /run/current-system && candidate -ef /nix/var/nix/profiles/system ]]; then
          echo "Already running the requested system"
          exit 0
        fi
        touch pending
      '')
      (lib.mkOrder 1100 ''rm -f "$RUNTIME_DIRECTORY/pending"'')
    ];
  };

  programs.git = {
    enable = true;
    package = pkgs.gitMinimal;
    config.safe.directory = "/etc/nixos";
  };

  home-manager = {
    useGlobalPkgs = true;
    useUserPackages = true;
    backupFileExtension = "before-home-manager";
    extraSpecialArgs = { inherit inputs commandHelp; };
    users.david.imports = [ ../home/common.nix ];
  };
}
