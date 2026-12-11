{ pkgs, ... }:

{
  services.pipewire.extraLadspaPackages = [ pkgs.rnnoise-plugin.ladspa ];

  services.pipewire.extraConfig.pipewire."20-office-speaker-eq" = {
    "context.modules" = [
      {
        name = "libpipewire-module-filter-chain";
        args = {
          "node.description" = "Office Speaker EQ";
          "filter.graph".nodes = [
            {
              type = "builtin";
              name = "room_resonance";
              label = "bq_peaking";
              # The office microphone measured a repeatable peak at 126.5 Hz.
              control = {
                Freq = 127.0;
                Gain = -12.0;
                Q = 8.0;
              };
            }
          ];
          "capture.props" = {
            "node.name" = "effect_input.office_room_eq";
            "media.class" = "Audio/Sink";
            "audio.position" = [
              "FL"
              "FR"
            ];
            "filter.smart" = true;
            "filter.smart.target"."node.name" = "alsa_output.pci-0000_31_00.4.analog-stereo";
          };
          "playback.props" = {
            "node.name" = "effect_output.office_room_eq";
            "node.passive" = true;
            "audio.position" = [
              "FL"
              "FR"
            ];
            "stream.dont-remix" = true;
          };
        };
      }
    ];
  };

  services.pipewire.extraConfig.pipewire."30-snowball-voice-filter" = {
    "context.modules" = [
      {
        name = "libpipewire-module-filter-chain";
        args = {
          "node.description" = "Blue Snowball Voice Filter";
          "audio.rate" = 48000;
          "audio.position" = [ "MONO" ];
          "filter.graph" = {
            nodes = [
              {
                type = "ladspa";
                name = "rnnoise";
                plugin = "librnnoise_ladspa";
                label = "noise_suppressor_mono";
                control = {
                  # Run suppression continuously to preserve quiet speech.
                  "VAD Threshold (%)" = 0.0;
                  "Retroactive VAD Grace (ms)" = 0.0;
                };
              }
              {
                type = "builtin";
                name = "rumble_cut";
                label = "bq_highpass";
                control = {
                  Freq = 75.0;
                  Q = 0.707;
                };
              }
              {
                type = "builtin";
                name = "office_resonance";
                label = "bq_peaking";
                control = {
                  Freq = 127.0;
                  Gain = -3.0;
                  Q = 5.0;
                };
              }
            ];
            links = [
              {
                output = "rnnoise:Output";
                input = "rumble_cut:In";
              }
              {
                output = "rumble_cut:Out";
                input = "office_resonance:In";
              }
            ];
          };
          "capture.props" = {
            "node.name" = "effect_input.snowball_voice";
            "node.passive" = true;
            "stream.dont-remix" = true;
          };
          "playback.props" = {
            "node.name" = "effect_output.snowball_voice";
            "media.class" = "Audio/Source";
            "filter.smart" = true;
            "filter.smart.target"."node.name" =
              "alsa_input.usb-BLUE_MICROPHONE_Blue_Snowball_797_2018_09_21_10687-00.mono-fallback";
          };
        };
      }
    ];
  };

  services.pipewire.wireplumber.extraConfig."51-preferred-microphone" = {
    "monitor.alsa.rules" = [
      {
        matches = [ { "node.name" = "~alsa_input.usb-BLUE_MICROPHONE_Blue_Snowball_.*"; } ];
        actions.update-props."priority.session" = 2500;
      }
    ];
  };
}
