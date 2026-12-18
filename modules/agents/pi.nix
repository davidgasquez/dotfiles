{
  config,
  lib,
  llmAgents,
  osConfig,
  pkgs,
  ...
}:

let
  inherit (llmAgents) pi;
  piPackage = pkgs.symlinkJoin {
    inherit (pi) name meta;
    paths = [ pi ];
    nativeBuildInputs = [ pkgs.makeWrapper ];
    postBuild = ''
      wrapProgram "$out/bin/pi" \
        --suffix PATH : "${lib.makeBinPath [ pkgs.nodejs_latest ]}"
    '';
  };
in
{
  programs.pi-coding-agent = {
    enable = true;
    package = piPackage;
    mutableSettings = true;
    settings = {
      defaultProvider = "openai";
      defaultModel = "gpt-6.3-astra";
      defaultThinkingLevel = "high";
      defaultTools = [ "+codemode" ];
      packages = [
        "npm:pi-web-access"
        "npm:@gotgenes/pi-anthropic-auth"
      ];
      hideThinkingBlock = true;
      quietStartup = "header";
      warnings.anthropicExtraUsage = false;
      theme = "frappe";
    };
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
          "${pkgs.systemd}/bin/systemctl --system is-active --quiet network-online.target";
      ExecStart = "${lib.getExe config.programs.pi-coding-agent.package} update --extensions --no-approve";
      TimeoutStartSec = "5min";
    };
  };

  systemd.user.timers.pi-extensions-update = {
    Unit.Description = "Update Pi extensions daily";
    Timer = {
      OnCalendar = "daily";
      Persistent = true;
    };
    Install.WantedBy = [ "timers.target" ];
  };
}
