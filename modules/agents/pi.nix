{
  config,
  lib,
  llmAgents,
  networkReady,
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
        --suffix PATH : "${lib.makeBinPath [ pkgs.nodejs_26 ]}"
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
      defaultModel = config.programs.codex.settings.model;
      defaultThinkingLevel = "high";
      defaultTools = [ "+codemode" ];
      extensions = [ "-builtin:llama.cpp" ];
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
      ExecCondition = networkReady;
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
