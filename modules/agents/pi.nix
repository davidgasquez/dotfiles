{
  config,
  lib,
  osConfig,
  pkgs,
  inputs,
  ...
}:

let
  pi = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.pi;
  piPackage = pkgs.symlinkJoin {
    inherit (pi) name meta;
    paths = [ pi ];
    nativeBuildInputs = [ pkgs.makeWrapper ];
    postBuild = ''
      wrapProgram "$out/bin/pi" \
        --suffix PATH : "${lib.makeBinPath [ pkgs.nodejs_24 ]}"
    '';
  };
in
{
  programs.pi-coding-agent = {
    enable = true;
    package = piPackage;
    mutableSettings = true;
    settings = lib.importJSON ./pi.json;
    keybindings = {
      "app.message.followUp" = "ctrl+enter";
    };
  };

  home.file.".pi/agent/extensions" = {
    source = ./pi/extensions;
    recursive = true;
  };
  home.file.".pi/agent/themes/frappe.json".source = ./pi/themes/frappe.json;

  systemd.user.services.pi-extensions-update = {
    Unit.Description = "Update Pi extensions";
    Service = {
      Type = "oneshot";
      ExecCondition =
        if osConfig.networking.networkmanager.enable then
          "${pkgs.networkmanager}/bin/nm-online --quiet --timeout=60"
        else
          lib.getExe (
            pkgs.writeShellApplication {
              name = "wait-network-online";
              runtimeInputs = [
                pkgs.coreutils
                pkgs.systemd
              ];
              text = ''
                for _ in $(seq 30); do
                  systemctl --system is-active --quiet network-online.target && exit 0
                  sleep 2
                done
                exit 1
              '';
            }
          );
      ExecStart = "${lib.getExe config.programs.pi-coding-agent.package} update --extensions --no-approve";
      TimeoutStartSec = "5min";
    };
  };

  systemd.user.timers.pi-extensions-update = {
    Unit.Description = "Update Pi extensions after boot and daily";
    Timer = {
      OnBootSec = "1min";
      OnCalendar = "daily";
      Persistent = true;
    };
    Install.WantedBy = [ "timers.target" ];
  };
}
