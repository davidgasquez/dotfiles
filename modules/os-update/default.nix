{
  config,
  lib,
  pkgs,
  ...
}:

let
  host = config.networking.hostName;
  update = pkgs.writeShellApplication {
    name = "os-update";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.gnugrep
      pkgs.jq
      pkgs.util-linux
      config.programs.git.package
      config.programs.ssh.package
      config.nix.package.out
    ];
    inheritPath = false;
    text = ''
      export PATH="$PATH:/run/wrappers/bin:/run/current-system/sw/bin"
      if (( EUID == 0 )); then echo 'Run os-update as david, not root' >&2; exit 1; fi
      checkout=/etc/nixos
      host=${lib.escapeShellArg host}
      lockMerge=${./merge-lock.jq}
    ''
    + builtins.readFile ./os-update.sh;
    derivationArgs.postCheck = ''
      PATH=${config.programs.git.package}/bin:${pkgs.util-linux}/bin:${pkgs.jq}/bin:$PATH \
        bash ${./test.sh} ${./os-update.sh} ${./merge-lock.jq}
    '';
  };
  runtime = "nixos-upgrade";
in
{
  environment.systemPackages = [ update ];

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
        env HOME=${config.users.users.david.home} ${lib.getExe update} --sync-clean build)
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
