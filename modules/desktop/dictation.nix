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
  rawExport = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9][0-9][0-9] *.md";
in
{
  imports = [ inputs.hex.homeManagerModules.hex ];

  programs.hex = {
    enable = true;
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
      "meetings.output_folder" = "${vault}/meetings";
      "meetings.summaries" = "off";
    };
  };

  systemd.user.paths.file-hex-meeting = {
    Unit = {
      Description = "Watch for finished Hex meeting exports";
      PartOf = [ "graphical-session.target" ];
    };
    Path = {
      PathExistsGlob = "${vault}/meetings/${rawExport}";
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
      ExecStart = ''${pi} -p --thinking low --no-extensions --no-skills --no-prompt-templates --no-context-files --no-mcp --no-approve --no-session "Rename the raw Hex export at ''${TRIGGER_PATH} to YYYY-MM-DD-short-description.md. Read only the header. Use read-only gog to match the calendar title and add the event link and verified attendance above the transcript when available. Fall back to the Hex title. Preserve the transcript byte for byte and never overwrite an existing file."'';
      Environment = [
        "PATH=${lib.makeBinPath [ pkgs.gogcli ]}:/run/current-system/sw/bin"
        "GOG_KEYRING_SERVICE_NAME=${config.home.sessionVariables.GOG_KEYRING_SERVICE_NAME}"
      ];
      TimeoutStartSec = "3min";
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
