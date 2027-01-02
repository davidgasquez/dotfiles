{ lib, pkgs, ... }:

let
  graillon = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
    pname = "graillon-free";
    version = "3.2";

    src = pkgs.fetchurl {
      url = "https://downloads.auburnsounds.com/graillon/Graillon-FREE-${finalAttrs.version}.zip";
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

      # The CLI and controller must come from the same release.
      agentVersion = "0.10.3";
      agentRelease = "https://github.com/BANANASJIM/bitwig-agent/releases/download/v${agentVersion}";
      bitwigAgent = pkgs.python3Packages.buildPythonApplication {
        pname = "bitwig-agent";
        version = agentVersion;
        format = "wheel";
        src = pkgs.fetchurl {
          url = "${agentRelease}/bitwig_agent-${agentVersion}-py3-none-any.whl";
          hash = "sha256-/4kSgD9RR0ZQ7MhkW+rw4H3i0LaDOGyI/OqaOJHnF7E=";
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
          "--set-default"
          "BITWIG_INSTALLATION_ROOT"
          "${pkgs.bitwig-studio}/libexec"
          "--set-default"
          "BITWIG_LOG_PATH"
          "${music}/.BitwigStudio/log/BitwigStudio.log"
          "--set-default"
          "BITWIG_PRESET_ROOTS"
          presetRoots
        ];

        # Home Manager owns the controller. Keep manual installs for alternate destinations.
        postInstall = ''
          substituteInPlace "$out/${pkgs.python3.sitePackages}/bitwig_agent/install.py" \
            --replace-fail 'default=_default_destination(), help="Bitwig Extensions directory"' \
              'help="Alternate Extensions directory (Home Manager installs the default)"' \
            --replace-fail 'args = parser.parse_args(argv)' ${lib.escapeShellArg ''
              args = parser.parse_args(argv)
                  if not args.mcp_config:
                      dest = args.destination
                      managed = Path(${builtins.toJSON extensionsDir}).resolve()
                      if dest is None or dest.resolve() == managed or (dest / _EXTENSION).is_symlink():
                          parser.error("Home Manager installs the extension. Use --destination for a separate copy.")
            ''} \
            --replace-fail 'sys.executable' '"${config.home.profileDirectory}/bin/bitwig-agent-mcp"' \
            --replace-fail '["-m", "bitwig_agent.frontends.mcp"]' '[]'
        '';

        pythonImportsCheck = [
          "bitwig_agent.install"
          "bitwig_agent.frontends.cli"
          "bitwig_agent.audio.analysis"
        ];
      };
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
        bitwigAgent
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
        hash = "sha256-pJ4eCpw9fILE4TImN7pZ/30ujKWCoF6X5ahOsazx4YU=";
      };
    };
}
