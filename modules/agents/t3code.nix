{
  config,
  inputs,
  lib,
  osConfig,
  pkgs,
  ...
}:

let
  agents = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system};
  cloudflaredPath = lib.getExe pkgs.cloudflared;
  providerPackages = [
    config.programs.codex.package
    config.programs.claude-code.package
    config.programs.pi-coding-agent.package
    agents.antigravity-cli
  ];
  t3codePackage =
    if osConfig.programs.hyprland.enable then
      (agents.t3code.override {
        inherit providerPackages;
      }).overrideAttrs
        (previous: {
          postInstall = (previous.postInstall or "") + ''
            wrapProgram "$out/bin/t3" \
              --set-default T3CODE_CLOUDFLARED_PATH "${cloudflaredPath}"
            wrapProgram "$desktop/bin/t3code-desktop" \
              --set-default T3CODE_CLOUDFLARED_PATH "${cloudflaredPath}" \
              --inherit-argv0
          '';
        })
    else
      pkgs.symlinkJoin {
        inherit (agents.t3code.unwrapped) name meta;
        paths = [ agents.t3code.unwrapped ];
        nativeBuildInputs = [ pkgs.makeWrapper ];
        postBuild = ''
          wrapProgram "$out/bin/t3" \
            --prefix PATH : "${lib.makeBinPath providerPackages}" \
            --set-default T3CODE_TELEMETRY_ENABLED false \
            --set-default T3CODE_CLOUDFLARED_PATH "${cloudflaredPath}"
        '';
      };
in
{
  programs.t3code = {
    enable = true;
    package = t3codePackage;
    userSettings = {
      linkedEnvironmentsEnabled = true;
      enableProviderUpdateChecks = false;
      enableAgentBrowserAccess = false;
      defaultAutoPull = true;
      branchNamePrefix = "";
      removeAgentCreditsOnMerge = true;
      idleCompaction = "beforeCacheExpires";
      autoResumeLimitedThreads = true;
      promptSuggestionsEnabled = true;
      defaultModelSelection = {
        instanceId = "antigravity";
        model = "gemini-4-neon";
        options = [
          {
            id = "thought_level";
            value = "high";
          }
        ];
      };
      fallbackModelSelection = {
        instanceId = "codex";
        model = "gpt-6.2-sol";
        options = [
          {
            id = "reasoningEffort";
            value = "high";
          }
          {
            id = "serviceTier";
            value = "ultrafast";
          }
          {
            id = "cyberAccessProgram";
            value = "standard";
          }
        ];
      };
      textGenerationModelSelection = {
        instanceId = "codex";
        model = "gpt-6.2-sol";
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
