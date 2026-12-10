{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:

let
  hex = lib.getExe config.programs.hex.package;
  pi = lib.getExe config.programs.pi-coding-agent.package;
  vault = "${config.home.homeDirectory}/projects/personal";
  meetings = "${vault}/meetings";
  rawExport = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9][0-9][0-9] *.md";
  fileMeetings = pkgs.writeShellScript "file-hex-meetings" ''
    shopt -s nullglob
    failed=0

    for meeting in ${lib.escapeShellArg meetings}/${lib.replaceStrings [ " " ] [ "\\ " ] rawExport}; do
      [[ -f "$meeting" && ! -L "$meeting" ]] || continue

      ${lib.getExe' pkgs.coreutils "timeout"} --kill-after=10s 3m \
        ${pi} -p --thinking low --no-extensions --no-skills --no-prompt-templates --no-context-files --no-mcp --no-approve --no-session \
        "Rename the raw Hex export at $meeting to YYYY-MM-DD-short-description.md. Process only this file and read only its header. Use read-only gog to match the calendar title and add the event link and verified attendance above the transcript when available. Fall back to the Hex title. Preserve the transcript byte for byte and never overwrite an existing file." || failed=1

      if [[ -e "$meeting" ]]; then
        printf 'Hex export was not filed: %s\n' "$meeting" >&2
        failed=1
      fi
    done

    exit "$failed"
  '';
in
{
  imports = [ inputs.hex.homeManagerModules.hex ];

  programs.hex = {
    enable = true;
    package =
      let
        inherit ((lib.importTOML "${inputs.hex}/Cargo.toml").package) version;

        release =
          {
            x86_64-linux = {
              arch = "x64";
              hash = "sha256-MFRA4RoukoL4b8qfNiIHKwXPjuT3Gy9C3QeBEgpD8qg=";
            };
            aarch64-linux = {
              arch = "arm64";
              hash = "sha256-ud7BFcbwSfCwmL3rNn09Z7FjNeTop4O4l5NgqRhZNDw=";
            };
          }
          .${pkgs.stdenv.hostPlatform.system};

        runtimeLibraries = with pkgs; [
          vulkan-loader
          alsa-lib
          wayland
          libxkbcommon
          fontconfig
          libxcb
          libx11
          libxcursor
          libxi
          pipewire
          libva
        ];
        runtimeTools = with pkgs; [
          curl
          wl-clipboard
          wtype
          ffmpeg-headless
        ];
        alsaPlugins = pkgs.symlinkJoin {
          name = "hex-alsa-plugins";
          paths = [
            "${pkgs.pipewire}/lib/alsa-lib"
            "${pkgs.alsa-plugins}/lib/alsa-lib"
          ];
        };
      in
      pkgs.stdenvNoCC.mkDerivation {
        pname = "hex-bin";
        inherit version;

        src = pkgs.fetchurl {
          url = "https://github.com/anomalyco/hex/releases/download/v${version}/hex-${version}-linux-${release.arch}.deb";
          inherit (release) hash;
        };

        nativeBuildInputs = with pkgs; [
          autoPatchelfHook
          autoAddDriverRunpath
          dpkg
          makeWrapper
        ];
        buildInputs = runtimeLibraries ++ [
          pkgs.openssl
          pkgs.stdenv.cc.cc.lib
        ];
        dontUnpack = true;
        dontConfigure = true;
        dontBuild = true;
        dontStrip = true;

        installPhase = ''
          runHook preInstall
          dpkg-deb -x "$src" unpacked
          mkdir -p "$out"
          mv unpacked/usr/{bin,share} "$out/"
          substituteInPlace "$out/share/applications/anomaly.hex.desktop" \
            --replace-fail /usr/bin/hex "$out/bin/hex"
          runHook postInstall
        '';

        postFixup = ''
          wrapProgram "$out/bin/hex" \
            --prefix PATH : ${lib.makeBinPath runtimeTools} \
            --prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath runtimeLibraries} \
            --set ALSA_PLUGIN_DIR ${alsaPlugins}
        '';

        meta = {
          description = "Local-first voice dictation";
          homepage = "https://anoma.ly/hex/";
          license = lib.licenses.mit;
          mainProgram = "hex";
          platforms = [
            "x86_64-linux"
            "aarch64-linux"
          ];
        };
      };
    autostart = true;
    model = "cohere_transcribe_2";
    language = "auto";
    installModel = true;
    settings = {
      shortcut_mode = "toggle";
      paste_with_shift = true;
      transcription_device = "gpu";
      recording_audio_behavior = "pause_media";
      indicator_position = "bottom";
      sound_effect_volume = 0.2;
      sound_theme = "signature";
      "capture.enabled" = true;
      "labs.keep_recordings" = true;
      "meetings.enabled" = true;
      "meetings.output_folder" = meetings;
      "meetings.summaries" = "off";
    };
  };

  systemd.user.paths.file-hex-meeting = {
    Unit = {
      Description = "Watch for finished Hex meeting exports";
      PartOf = [ "graphical-session.target" ];
    };
    Path = {
      PathExistsGlob = "${meetings}/${rawExport}";
      TriggerLimitIntervalSec = "15min";
      TriggerLimitBurst = 4;
    };
    Install.WantedBy = [ "graphical-session.target" ];
  };

  systemd.user.services.file-hex-meeting = {
    Unit = {
      Description = "Name a finished Hex meeting and add calendar details";
      PartOf = [ "graphical-session.target" ];
    };
    Service = {
      Type = "oneshot";
      WorkingDirectory = vault;
      ExecStart = fileMeetings;
      Environment = [
        "PATH=${lib.makeBinPath [ pkgs.gogcli ]}:/run/current-system/sw/bin"
        "GOG_KEYRING_SERVICE_NAME=${config.home.sessionVariables.GOG_KEYRING_SERVICE_NAME}"
      ];
      UMask = "0077";
    };
  };

  systemd.user.services.hex = {
    Unit = {
      After = [
        "xdg-desktop-portal.service"
        "xdg-desktop-portal-hyprland.service"
      ];
      PartOf = [
        "xdg-desktop-portal.service"
        "xdg-desktop-portal-hyprland.service"
      ];
    };
    Service.Environment = [
      "PATH=${
        lib.makeBinPath [
          pkgs.pipewire
          pkgs.pulseaudio
        ]
      }:/run/current-system/sw/bin"
    ];
    Install.WantedBy = [
      "xdg-desktop-portal.service"
      "xdg-desktop-portal-hyprland.service"
    ];
  };

  wayland.windowManager.hyprland.extraConfig = lib.mkAfter ''
    hl.bind("ALT + SPACE", hl.dsp.global("anomaly.hex:dictation"), { description = "Toggle dictation" })
    hl.bind("F9", hl.dsp.global("anomaly.hex:capture"), { description = "Annotate with Hex" })
    hl.bind("CTRL + ALT + V", hl.dsp.global("anomaly.hex:paste-last"), { description = "Paste last dictation" })
    hl.bind("ESCAPE", hl.dsp.exec_cmd("${hex} dictation cancel"), { non_consuming = true })
  '';
}
