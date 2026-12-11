{
  config,
  inputs,
  lib,
  osConfig,
  pkgs,
  ...
}:

let
  system = pkgs.stdenv.hostPlatform.system;
  agents = inputs.llm-agents.packages.${system};
  # Numtide PR #13408 builds v0.1.15 with a pnpm version that accepts its lockfile.
  t3code =
    if osConfig.networking.hostName == "helix" && lib.versionOlder agents.t3code.version "0.1.15" then
      inputs.t3code-hotfix.packages.${system}.t3code
    else
      agents.t3code;
  cloudflaredPath = lib.getExe pkgs.cloudflared;
in
{
  home.packages = [ agents.antigravity-cli ];

  programs.t3code = {
    enable = true;
    package =
      (t3code.override {
        providerPackages = [
          config.programs.codex.package
          config.programs.claude-code.package
          config.programs.pi-coding-agent.package
          agents.antigravity-cli
        ];
      }).overrideAttrs
        (previous: {
          postInstall = (previous.postInstall or "") + ''
            wrapProgram "$out/bin/t3" \
              --set-default T3CODE_CLOUDFLARED_PATH "${cloudflaredPath}"
            wrapProgram "$desktop/bin/t3code-desktop" \
              --set-default T3CODE_CLOUDFLARED_PATH "${cloudflaredPath}" \
              --inherit-argv0
          '';
        });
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
