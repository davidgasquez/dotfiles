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
in
{
  environment.systemPackages = [ inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.os-doctor ];
  environment.etc."os-doctor.json".text = builtins.toJSON policy;
}
