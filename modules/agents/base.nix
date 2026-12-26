{
  flakePackages,
  lib,
  llmAgents,
  osConfig,
  pkgs,
  ...
}:

let
  desktop = osConfig.programs.hyprland.enable;
  desktopSkills = [
    "browser"
    "computer-use"
    "gog"
    "slacrawl"
    "wacli"
  ];
  skills = lib.filterAttrs (
    name: type:
    type == "directory"
    && builtins.pathExists (./skills + "/${name}/SKILL.md")
    && (desktop || !builtins.elem name desktopSkills)
  ) (builtins.readDir ./skills);
  sources = lib.fileset.toSource {
    root = ./skills;
    fileset = lib.fileset.unions (map (name: ./skills + "/${name}") (builtins.attrNames skills));
  };
  playwrightCore = pkgs.fetchzip {
    url = "https://registry.npmjs.org/playwright-core/-/playwright-core-1.66.1.tgz";
    hash = "sha256-lGGZyW72mVo6KgnT37XYJBe7vlQUfzzShb3OIKrlRpQ=";
  };
  agentSkills = pkgs.runCommand "agent-skills" { } ''
    cp -r ${sources} "$out"
    chmod -R u+w "$out"
    ${lib.optionalString desktop ''
      cp ${flakePackages.slacrawl.src}/.agents/skills/slacrawl/SKILL.md "$out/slacrawl/guide.md"
      cp ${flakePackages.wacli}/share/doc/wacli/README.md "$out/wacli/guide.md"
      mkdir -p "$out/browser/node_modules"
      ln -s ${playwrightCore} "$out/browser/node_modules/playwright-core"
      substituteInPlace "$out/browser/scripts/browser.mjs" \
        --replace-fail '/usr/bin/env node' '${lib.getExe pkgs.nodejs_26}' \
        --replace-fail "'secret-tool'" "'${pkgs.libsecret}/bin/secret-tool'"
    ''}

    for skill in "$out"/*; do
      mkdir -p "$skill/agents"
      printf 'policy:\n  allow_implicit_invocation: false\n' > "$skill/agents/openai.yaml"
    done
  '';
in
{
  imports = [
    ./claude.nix
    ./codex.nix
    ./pi.nix
    ./t3code.nix
  ];

  home.packages = [
    llmAgents.antigravity-cli
    pkgs.file
    pkgs.poppler-utils
    pkgs.unzip
    flakePackages.qmd
  ];

  home.file =
    lib.concatMapAttrs (name: _: {
      ".agents/skills/${name}".source = "${agentSkills}/${name}";
      ".claude/skills/${name}".source = "${agentSkills}/${name}";
    }) skills
    // {
      ".gemini/config/skills".source = agentSkills;
    };
}
