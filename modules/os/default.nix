{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:

let
  inherit (config) services;
  inherit (lib) optional optionals;
  owner = config.home-manager.users.david;
  home = owner.systemd.user;
  desktop = config.programs.hyprland.enable;
  system = pkgs.stdenv.hostPlatform.system;
  llmAgents = inputs.llm-agents.packages.${system};
  flakePackages = inputs.self.packages.${system};
  storePath = pkg: builtins.unsafeDiscardStringContext (toString pkg);
  # Key provenance by exact store output. A shadowing command must never inherit
  # the deployed package's source.
  from = input: packages: lib.genAttrs (map storePath packages) (_: input);
  packageInputs =
    from "self" (
      [
        os
        flakePackages.pi-roam
      ]
      ++ optional desktop flakePackages.slacrawl
    )
    // from "nixpkgs" (
      [
        services.tailscale.package
        pkgs.gitMinimal
      ]
      ++ optionals desktop [
        pkgs.spotify
        pkgs.slack
        owner.programs.google-chrome.finalPackage
      ]
    )
    // from "llm-agents" (
      [
        owner.programs.claude-code.package
        owner.programs.codex.package
        owner.programs.pi-coding-agent.package
        llmAgents.antigravity-cli
      ]
      ++ optionals desktop [
        llmAgents.chatgpt
        llmAgents.grok-bot
      ]
    )
    // from "nix-t3code" [ owner.programs.t3code.package ]
    // lib.optionalAttrs desktop (
      from "hex" [ owner.programs.hex.package ]
      // from "hypruse" [ inputs.hypruse.packages.${system}.default ]
      // from "nix-openclaw-tools" [ flakePackages.gogcli ]
    );
  timers = units: map (name: "${name}.timer") (builtins.attrNames units);
  automatic = targets: builtins.elem "timers.target" targets;
  required =
    _: fs:
    !lib.any (o: builtins.elem o fs.options) [
      "nofail"
      "noauto"
      "x-systemd.automount"
      "_netdev"
    ];

  # Only declare persistent units. WantedBy alone also includes oneshots,
  # optional apps and services that start on demand and then exit normally.
  policy = {
    version = 1;
    host = config.networking.hostName;
    user = "david";
    inherit desktop;
    linger = config.users.users.david.linger;
    inotifyWatches = config.boot.kernel.sysctl."fs.inotify.max_user_watches";
    inotifyInstances = config.boot.kernel.sysctl."fs.inotify.max_user_instances";
    # Tools can raise a low soft limit, but not a low hard limit.
    openFiles = 65536;
    mounts =
      lib.mapAttrs (_: fs: fs.fsType) (lib.filterAttrs required config.fileSystems)
      // lib.optionalAttrs config.boot.tmp.useTmpfs { "/tmp" = "tmpfs"; };
    minFree = config.nix.settings.min-free;
    maxFree = config.nix.settings.max-free;
    zram = config.zramSwap.enable;
    upgrade = config.system.autoUpgrade.enable;
    # The active generation can be newer than the checkout. Record the
    # deployed lock and upstream commit times, not the last rebuild time.
    lockSha256 = builtins.hashFile "sha256" ../../flake.lock;
    inputTimes = lib.mapAttrs (_: input: input.lastModified or 0) (removeAttrs inputs [ "self" ]);
    inputRevs = lib.mapAttrs (_: input: input.rev or null) (removeAttrs inputs [ "self" ]);
    inherit packageInputs;
    deviceTree = config.hardware.deviceTree.name or null;
    battery = lib.optionalAttrs services.upower.enable {
      low = services.upower.percentageLow;
      critical = services.upower.percentageCritical;
      action = services.upower.percentageAction;
    };
    system = [
      "nix-daemon.socket"
      "systemd-journald.service"
      "systemd-logind.service"
      "systemd-timesyncd.service"
      "systemd-oomd.service"
      "firewall.service"
      "home-manager-david.service"
    ]
    ++ optionals services.tailscale.enable [
      "tailscaled.service"
      "tailscaled-set.service"
    ]
    ++ optional config.networking.networkmanager.enable "NetworkManager.service"
    ++ optional (config.systemd.services ? dhcpcd) "dhcpcd.service"
    ++ optional services.resolved.enable "systemd-resolved.service"
    ++ optional services.greetd.enable "greetd.service"
    ++ optional services.avahi.enable "avahi-daemon.service"
    ++ optional services.asusd.enable "asusd.service"
    ++ optional services.openssh.enable (
      if services.openssh.startWhenNeeded then "sshd.socket" else "sshd.service"
    );
    session =
      optionals services.pipewire.enable [
        "pipewire.socket"
        "pipewire-pulse.socket"
      ]
      ++ optional (home.services ? codex-remote-control) "codex-remote-control.service"
      ++ optional (!desktop && home.services ? t3code) "t3code.service";
    # The desktop T3 Code app can be closed independently of the session.
    graphical = optionals desktop (
      [ "pi-roam.service" ]
      ++ optional services.sunshine.enable "sunshine.service"
      ++ optional (home.services ? pi-roam-serve) "pi-roam-serve.service"
      ++ optional (home.services ? ac-power-sync) "ac-power-sync.service"
    );
    systemTimers = [
      "systemd-tmpfiles-clean.timer"
    ]
    ++ timers (lib.filterAttrs (_: unit: unit.enable && automatic unit.wantedBy) config.systemd.timers);
    userTimers = [
      "systemd-tmpfiles-clean.timer"
    ]
    ++ timers (lib.filterAttrs (_: unit: automatic (unit.Install.WantedBy or [ ])) home.timers);
  };
  os = inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.os;
  host = config.networking.hostName;
  runtime = "nixos-upgrade";
in
{
  environment.systemPackages = [ os ];
  environment.etc."os-doctor.json".text = builtins.toJSON policy;
  # Let NixOS own the timer, activation and reboot window. Both boot and
  # switch must use the exact same prebuilt system, never re-evaluate a flake.
  system.autoUpgrade = {
    enable = true;
    upgrade = false;
    flags = lib.mkForce [
      "--store-path"
      "/run/${runtime}/system"
    ];
  };

  systemd.services.nixos-upgrade = {
    serviceConfig = {
      RuntimeDirectory = runtime;
      Nice = 10;
      IOSchedulingClass = "idle";
    };
    # Hold the manual switch lock through the stock script, not just ExecStartPre.
    script = lib.mkBefore ''
      exec 9</etc/nixos
      ${pkgs.util-linux}/bin/flock -w 60 9 || { echo 'Another update is running' >&2; exit 1; }
      system=$(${pkgs.util-linux}/bin/runuser -u david -- \
        env HOME=${config.users.users.david.home} ${lib.getExe os} upgrade build --sync-clean)
      if [[ ! $system =~ ^/nix/store/[0-9a-z]{32}-nixos-system-${host}-[[:alnum:].+_-]+$ ||
            -L $system || ! -f $system/nixos-version || ! -x $system/bin/switch-to-configuration ]]; then
        echo 'Invalid system build result' >&2
        exit 1
      fi
      # Only desktops record a successful switch. Tau must recheck its
      # reboot window even when the profile already points to this build.
      if [[ $system -ef "$RUNTIME_DIRECTORY/activated" &&
            $system -ef /run/current-system && $system -ef /nix/var/nix/profiles/system ]]; then
        echo 'Already up to date'
        exit 0
      fi
      rm -f "$RUNTIME_DIRECTORY/activated"
      nix-store --realise --add-root "$RUNTIME_DIRECTORY/system" "$system" >/dev/null
    '';
  };
}
