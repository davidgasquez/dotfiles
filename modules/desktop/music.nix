{ lib, pkgs, ... }:

let
  # The CLI and controller must come from the same release.
  agentVersion = "0.10.2";
  agentRelease = "https://github.com/BANANASJIM/bitwig-agent/releases/download/v${agentVersion}";
  bitwigAgent = pkgs.python3Packages.buildPythonApplication {
    pname = "bitwig-agent";
    version = agentVersion;
    format = "wheel";
    src = pkgs.fetchurl {
      url = "${agentRelease}/bitwig_agent-${agentVersion}-py3-none-any.whl";
      hash = "sha256-M2D3mXZpR/I4hxtmjbN7FlfhXkyvlVaz6kOhw3kK+rU=";
    };

    dependencies = with pkgs.python3Packages; [
      mcp
      mido
      pydantic
      wcwidth
      numpy
      scipy
      soundfile
    ];

    # Live audio uses pw-link, pw-record and pactl against the existing PipeWire session.
    makeWrapperArgs = [
      "--prefix"
      "PATH"
      ":"
      (lib.makeBinPath [
        pkgs.pipewire
        pkgs.pulseaudio
      ])
    ];
    pythonImportsCheck = [
      "bitwig_agent.frontends.cli"
      "bitwig_agent.audio.analysis"
    ];
  };

  graillon = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
    pname = "graillon-free";
    version = "3.2";

    src = pkgs.fetchurl {
      url = "https://www.auburnsounds.com/downloads/Graillon-FREE-${finalAttrs.version}.zip";
      hash = "sha256-2e0lS9asidXF5nA4Pewssaz0OnLGLr8uRAHQOf9r2hg=";
    };

    nativeBuildInputs = [ pkgs.unzip ];
    buildCommand = ''
      unzip -j "$src" '*/Linux/Linux-64b-CLAP-FREE/*.clap' '*/license.html'
      install -Dm755 *.clap -t "$out/lib/clap"
      install -Dm644 license.html -t "$out/share/doc/graillon-free"
    '';

    meta = {
      homepage = "https://www.auburnsounds.com/products/Graillon.html";
      license = lib.licenses.unfree;
      sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
      platforms = [ "x86_64-linux" ];
    };
  });
in
{
  nixpkgs.config.allowUnfreePackages = [
    "bitwig-studio6"
    "graillon-free"
    "vital"
  ];

  home-manager.users.david =
    { config, ... }:
    let
      inherit (config.xdg.userDirs) music;
      extensionsDir = "${music}/Bitwig Studio/Extensions";
      presetRoots = lib.concatStringsSep ":" [
        "${music}/Bitwig Studio/Library"
        "${music}/.BitwigStudio/installed-packages"
      ];
    in
    {
      home.packages = with pkgs; [
        # The native launcher uses HOME and the JVM uses user.home.
        (runCommand "bitwig-studio-${bitwig-studio.version}" { nativeBuildInputs = [ makeWrapper ]; } ''
          makeWrapper ${lib.getExe bitwig-studio} "$out/bin/bitwig-studio" \
            --set HOME ${lib.escapeShellArg music} \
            --suffix JAVA_TOOL_OPTIONS ' ' ${lib.escapeShellArg "-Duser.home=${music}"} \
            --prefix CLAP_PATH : ${lib.escapeShellArg "${config.home.profileDirectory}/lib/clap"}
          ln -s ${bitwig-studio}/share "$out/share"
        '')
        # Match Bitwig Studio's Music-based user home and Nix installation layout.
        (runCommand "bitwig-agent-${bitwigAgent.version}" { nativeBuildInputs = [ makeWrapper ]; } ''
          for bin in bitwig-agent bitwig-agent-mcp; do
            makeWrapper "${bitwigAgent}/bin/$bin" "$out/bin/$bin" \
              --set-default BITWIG_INSTALLATION_ROOT ${lib.escapeShellArg "${bitwig-studio}/libexec"} \
              --set-default BITWIG_LOG_PATH ${lib.escapeShellArg "${music}/.BitwigStudio/log/BitwigStudio.log"} \
              --set-default BITWIG_PRESET_ROOTS ${lib.escapeShellArg presetRoots}
          done
          makeWrapper "${bitwigAgent}/bin/bitwig-agent-install" "$out/bin/bitwig-agent-install" \
            --add-flag ${lib.escapeShellArg "--destination=${extensionsDir}"}
        '')
        qpwgraph

        surge-xt
        vital
        chow-tape-model
        dragonfly-reverb
        graillon
        lsp-plugins
      ];

      home.file."${extensionsDir}/BitwigAgent.bwextension".source = pkgs.fetchurl {
        url = "${agentRelease}/BitwigAgent.bwextension";
        hash = "sha256-GXRhIsjkLmfNhoBBhDkBj/rpqkpUr5wMkaPsaJEDCyA=";
      };
    };
}
