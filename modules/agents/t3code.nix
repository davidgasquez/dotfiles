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
  nightly = inputs.nix-t3code.packages.${system}.t3code-nightly;
  inherit (nightly) unwrapped;
  chromium =
    inputs.nix-t3code.inputs.nixpkgs.legacyPackages.${system}.playwright-driver.components.chromium-headless-shell;
  shellDir =
    if pkgs.stdenv.hostPlatform.isAarch64 then
      "chrome-headless-shell-linux-arm64"
    else
      "chrome-headless-shell-linux64";
  providerPackages = [
    config.programs.codex.package
    config.programs.claude-code.package
    config.programs.pi-coding-agent.package
    llmAgents.antigravity-cli
  ];
  # The upstream wrapper forces its own launcher, bypassing our Hyprland service.
  t3codePackage =
    pkgs.runCommand nightly.name
      {
        inherit (nightly) version;
        meta = nightly.meta // {
          mainProgram = "t3";
        };
        nativeBuildInputs = [ pkgs.makeBinaryWrapper ];
      }
      ''
        mkdir -p "$out/share"
        ln -s ${unwrapped}/share/{bash-completion,fish,zsh} "$out/share/"
        commonArgs=(
          --prefix PATH : "${lib.makeBinPath providerPackages}"
          --set-default T3CODE_TELEMETRY_ENABLED false
          --set-default T3CODE_CLOUDFLARED_PATH "${lib.getExe pkgs.cloudflared}"
          --set-default T3CODE_RESOURCE_MONITOR_PATH "${lib.getExe nightly.resourceMonitor}"
          --set-default T3CODE_BROWSER_EXECUTABLE_PATH "${chromium}/${shellDir}/chrome-headless-shell"
        )
        makeBinaryWrapper ${unwrapped}/bin/t3 "$out/bin/t3" "''${commonArgs[@]}"
        ${lib.optionalString osConfig.programs.hyprland.enable ''
          ln -s ${unwrapped}/share/{applications,icons} "$out/share/"
          makeBinaryWrapper ${unwrapped}/bin/t3code-desktop "$out/bin/t3code-desktop" \
            "''${commonArgs[@]}" --inherit-argv0 \
            --prefix PATH : "${
              lib.makeBinPath [
                pkgs.desktop-file-utils
                pkgs.xdg-utils
              ]
            }" \
            --set-default T3CODE_DESKTOP_LAUNCHER_PATH "$out/bin/t3code-desktop"
        ''}
      '';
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
      backgroundCompactionEnabled = true;
      threadGroupsEnabled = false;
      guestSharingEnabled = false;
      workflowsEnabled = false;
      mcpGatewayEnabled = false;
      simlockDeviceHostsEnabled = false;
      agentFeedback.mode = "off";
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
