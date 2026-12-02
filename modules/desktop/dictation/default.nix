{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:

let
  hex = lib.getExe config.programs.hex.package;
  parakeetUltra = pkgs.fetchurl {
    url = "https://huggingface.co/handy-computer/parakeet-ultra-gguf/resolve/a1539be1b849ea7463b88343e5277b373d0c4ea9/parakeet-ultra-Q8_0.gguf";
    hash = "sha256-AHpZdh6SWHefGJ3zlrUNErg7tbeeZt9LlVwjDS8qClk=";
  };
  modelSettings = pkgs.writeText "hex-model.json" (
    builtins.toJSON {
      "transcription.model" = "parakeet_ultra";
      "transcription.language" = "auto";
    }
  );
in
{
  imports = [ inputs.hex.homeManagerModules.hex ];

  programs.hex = {
    enable = true;
    autostart = true;
    shortcut = "option+space";
    settings = {
      shortcut_mode = "toggle";
      paste_last_hotkey = "control+option+v";
      "capture.enabled" = true;
      "capture.hotkey" = "f9";
      "labs.parakeet_ultra" = true;
      "meetings.enabled" = true;
      "meetings.output_folder" = null;
      "meetings.summaries" = "off";
    };
  };

  xdg.dataFile."hex/models/parakeet-ultra-Q8_0.gguf".source = parakeetUltra;

  # Hex validates model selection before applying Labs settings in the same batch.
  home.activation.hexModel = lib.hm.dag.entryAfter [ "hexSettings" ] ''
    run ${lib.getExe' pkgs.coreutils "env"} HEX_APPLICATION_SUPPORT_DIR=${lib.escapeShellArg "${config.xdg.dataHome}/hex"} \
      ${hex} settings apply ${modelSettings}
  '';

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
