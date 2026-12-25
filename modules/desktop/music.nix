{ lib, pkgs, ... }:

let
  # The CLI and controller must come from the same release.
  agentVersion = "0.10.1";
  agentRelease = "https://github.com/BANANASJIM/bitwig-agent/releases/download/v${agentVersion}";
  bitwigAgent = pkgs.python3Packages.buildPythonApplication {
    pname = "bitwig-agent";
    version = agentVersion;
    format = "wheel";
    src = pkgs.fetchurl {
      url = "${agentRelease}/bitwig_agent-${agentVersion}-py3-none-any.whl";
      hash = "sha256-T5A01EDaC4Lhc3E2DC6pWtJFnCQxMv4CMg+7qND9+RM=";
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
    installPhase = ''
      install -Dm755 Linux/Linux-64b-CLAP-FREE/*.clap -t "$out/lib/clap"
      install -Dm644 license.html -t "$out/share/doc/graillon-free"
    '';
    # Bitwig already loads libX11 and libgcc_s, so keep the vendor binary intact.
    dontFixup = true;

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

  home-manager.users.david = { config, ... }: {
    home.packages = with pkgs; [
      bitwig-studio
      bitwigAgent
      qpwgraph

      surge-xt
      vital
      chow-tape-model
      dragonfly-reverb
      graillon
      lsp-plugins
    ];

    home.file."Bitwig Studio/Extensions/BitwigAgent.bwextension".source = pkgs.fetchurl {
      url = "${agentRelease}/BitwigAgent.bwextension";
      hash = "sha256-0iqiacuRjwgtU/w+W09Icjty0E3zAk6rhvoTLAa5R8o=";
    };

    # Let Bitwig discover the plugins without also indexing their VST copies.
    home.file.".clap" = {
      source = "${config.home.path}/lib/clap";
      recursive = true;
    };
  };
}
