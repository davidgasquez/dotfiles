{
  config,
  inputs,
  lib,
  llmAgents,
  networkReady,
  pkgs,
  ...
}:

{
  home.packages = [ inputs.pi-roam.packages.${pkgs.stdenv.hostPlatform.system}.pi-roam ];

  programs.pi-coding-agent = {
    enable = true;
    package = llmAgents.pi;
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
