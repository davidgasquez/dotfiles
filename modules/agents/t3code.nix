{
  config,
  inputs,
  lib,
  llmAgents,
  osConfig,
  pkgs,
  ...
}:

let
  system = pkgs.stdenv.hostPlatform.system;
  codex = config.programs.codex.settings;
  nightly = inputs.nix-t3code.packages.${system}.t3code-nightly;
  providerPackages = [
    config.programs.codex.package
    config.programs.claude-code.package
    config.programs.pi-coding-agent.package
    llmAgents.antigravity-cli
  ];
  # Extend the upstream binary wrappers in place. URL launches must come back
  # through the same provider PATH and telemetry defaults as the CLI.
  t3codePackage = (nightly.override { enableCloudflared = false; }).overrideAttrs (prev: {
    meta = prev.meta // {
      mainProgram = "t3";
    };
    buildCommand = ''
      wrapProgram() {
        wrapProgramBinary "$@" \
          --prefix PATH : "${lib.makeBinPath providerPackages}" \
          --set-default T3CODE_TELEMETRY_ENABLED false \
          --set-default T3CODE_CLOUDFLARED_PATH "${lib.getExe pkgs.cloudflared}"
      }
    ''
    + prev.buildCommand
    + ''
      # Only expose launchers, completions and the desktop icon. Home Manager
      # installs the desktop entry with our window and tray coordinator.
      rm -rf "$out/libexec" "$out/share/applications"
    ''
    + lib.optionalString (!osConfig.programs.hyprland.enable) ''
      rm -rf "$out/share/icons" "$out/bin/t3code-desktop" "$out/bin/.t3code-desktop-wrapped"*
    '';
  });
in
{
  programs.t3code = {
    enable = true;
    package = t3codePackage;
    userSettings = {
      enableProviderUpdateChecks = false;
      enableAgentBrowserAccess = false;
      defaultAutoPull = true;
      fastWorktreeCheckout = true;
      branchNamePrefix = "";
      removeAgentCreditsOnMerge = true;
      idleCompaction = "beforeCacheExpires";
      backgroundCompactionEnabled = true;
      threadGroupsEnabled = false;
      guestSharingEnabled = false;
      workflowsEnabled = false;
      agentFeedback.mode = "off";
      autoResumeLimitedThreads = true;
      promptSuggestionsEnabled = true;
      defaultModelSelection = {
        instanceId = "codex";
        inherit (codex) model;
        options = [
          {
            id = "reasoningEffort";
            value = codex.model_reasoning_effort;
          }
          {
            id = "serviceTier";
            value = codex.service_tier;
          }
          {
            id = "cyberAccessProgram";
            value = "standard";
          }
        ];
      };
      fallbackModelSelection = {
        instanceId = "antigravity";
        model = "gemini-4-neon";
        options = [
          {
            id = "thought_level";
            value = "high";
          }
        ];
      };
      textGenerationModelSelection = {
        instanceId = "codex";
        inherit (codex) model;
      };
      providerInstances = {
        pi = {
          driver = "pi";
          enabled = true;
        };
        antigravity = {
          driver = "antigravity";
          enabled = true;
        };
        cursor = {
          driver = "cursor";
          enabled = false;
        };
      };
      storageCleanup = {
        worktreeAfterDays = 10;
        worktreeSettledAfterDays = 2;
        worktreeOnMerge = true;
        worktreeOnDelete = true;
        worktreeUnchanged = true;
        browserArtifactsAfterDays = 14;
        logsAfterDays = 14;
      };
    };
  };
}
