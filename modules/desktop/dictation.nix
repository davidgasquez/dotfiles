{
  commandHelp,
  config,
  flakePackages,
  inputs,
  lib,
  pkgs,
  ...
}:

let
  hex = lib.getExe config.programs.hex.package;
  vault = "${config.home.homeDirectory}/${config.programs.obsidian.vaults.personal.target}";
  meetings = "${vault}/meetings";
  rawExport = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9][0-9][0-9] *.md";
  fileMeetings = pkgs.writeShellApplication {
    name = "file-hex-meetings";
    runtimeInputs = [
      pkgs.coreutils
      flakePackages.gogcli
      config.programs.pi-coding-agent.package
    ];
    text = ''
      ${commandHelp "file-hex-meetings" "Use Pi and calendar details to rename and annotate new Hex meeting exports."}
      shopt -s nullglob
      failed=0

      for meeting in ${lib.escapeShellArg meetings}/${lib.replaceStrings [ " " ] [ "\\ " ] rawExport}; do
        [[ -f "$meeting" && ! -L "$meeting" ]] || continue

        timeout --kill-after=10s 3m \
          pi -p --thinking low --no-extensions --no-skills --no-prompt-templates --no-context-files --no-mcp --no-approve --no-session \
          "Rename the raw Hex export at $meeting to YYYY-MM-DD-short-description.md. Process only this file and read only its header. Use read-only gog to match the calendar title and add the event link and verified attendance above the transcript when available. Fall back to the Hex title. Preserve the transcript byte for byte and never overwrite an existing file." || failed=1

        if [[ -e "$meeting" ]]; then
          printf 'Hex export was not filed: %s\n' "$meeting" >&2
          failed=1
        fi
      done

      exit "$failed"
    '';
  };
in
{
  imports = [ "${inputs.hex}/nix/hm-module.nix" ];

  programs.hex = {
    enable = true;
    package =
      let
        # Reuse the pinned Linux runtime without compiling Hex and its Vulkan backend.
        upstream = pkgs.callPackage "${inputs.hex}/nix/package.nix" { openblas = pkgs.openblasCompat; };
        inherit (upstream) version;
        inherit (upstream.devShell) LD_LIBRARY_PATH ALSA_PLUGIN_DIR;
        runtimeTools = with pkgs; [
          curl
          wl-clipboard
          wtype
          ffmpeg-headless
          pipewire
          pulseaudio
        ];
      in
      pkgs.stdenvNoCC.mkDerivation {
        pname = "hex-bin";
        inherit version;

        src = pkgs.fetchurl {
          url = "https://github.com/anomalyco/hex/releases/download/v${version}/hex-${version}-linux-x64.deb";
          hash = "sha256-Xvvbdnp/qwwHMW8J1jee6PBk/ytiqPV9Hm/dqeH3Owk=";
        };

        nativeBuildInputs = with pkgs; [
          autoPatchelfHook
          autoAddDriverRunpath
          dpkg
          makeWrapper
        ];
        buildInputs = with pkgs; [
          alsa-lib
          libxkbcommon
          openssl
          stdenv.cc.cc.lib
          vulkan-loader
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
            --prefix LD_LIBRARY_PATH : ${LD_LIBRARY_PATH} \
            --set ALSA_PLUGIN_DIR ${ALSA_PLUGIN_DIR}
        '';

        meta = {
          inherit (upstream.meta)
            description
            homepage
            license
            mainProgram
            ;
          platforms = [ "x86_64-linux" ];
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
      ExecStart = lib.getExe fileMeetings;
      Environment = [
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
    Install.WantedBy = [
      "xdg-desktop-portal.service"
      "xdg-desktop-portal-hyprland.service"
    ];
  };

  wayland.windowManager.hyprland.extraConfig = lib.mkAfter ''
    hl.bind("ALT + SPACE", hl.dsp.global("anomaly.hex:dictation"), { description = "Toggle dictation" })
    hl.bind("F9", hl.dsp.global("anomaly.hex:capture"), { description = "Annotate with Hex" })
    hl.bind("CTRL + ALT + V", hl.dsp.global("anomaly.hex:paste-last"), { description = "Paste last dictation" })
    hl.bind("ESCAPE", hl.dsp.exec_cmd("${hex} dictation cancel"), { description = "Cancel dictation", non_consuming = true })
  '';
}
