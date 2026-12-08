{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:

let
  hex = lib.getExe config.programs.hex.package;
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
      "meetings.output_folder" = null;
      "meetings.summaries" = "off";
    };
  };

  systemd.user.services.hex.Service.Environment = [
    "PATH=${
      lib.makeBinPath [
        pkgs.pipewire
        pkgs.pulseaudio
      ]
    }:/run/current-system/sw/bin"
  ];

  wayland.windowManager.hyprland.extraConfig = lib.mkAfter ''
    hl.bind("ALT + SPACE", hl.dsp.global("anomaly.hex:dictation"), { description = "Toggle dictation" })
    hl.bind("F9", hl.dsp.global("anomaly.hex:capture"), { description = "Annotate with Hex" })
    hl.bind("CTRL + ALT + V", hl.dsp.global("anomaly.hex:paste-last"), { description = "Paste last dictation" })
    hl.bind("ESCAPE", hl.dsp.exec_cmd("${hex} dictation cancel"), { non_consuming = true })
  '';
}
