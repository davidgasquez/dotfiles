{
  config,
  lib,
  llmAgents,
  osConfig,
  pkgs,
  ...
}:

let
  cloudflaredPath = lib.getExe pkgs.cloudflared;
  providerPackages = [
    config.programs.codex.package
    config.programs.claude-code.package
    config.programs.pi-coding-agent.package
    llmAgents.antigravity-cli
  ];
  t3codePackage =
    if osConfig.programs.hyprland.enable then
      (llmAgents.t3code.override {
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
        inherit (llmAgents.t3code.unwrapped) name meta;
        paths = [ llmAgents.t3code.unwrapped ];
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
        instanceId = "codex";
        model = "gpt-6.3-astra";
        options = [
          {
            id = "reasoningEffort";
            value = "high";
          }
          {
            id = "serviceTier";
            value = "priority";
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
        model = "gpt-6.3-astra";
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
