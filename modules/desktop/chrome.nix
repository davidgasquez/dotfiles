{
  lib,
  osConfig,
  pkgs,
  ...
}:

let
  chromeVaapi =
    if osConfig.networking.hostName == "helix" then pkgs.callPackage ./chrome-vaapi { } else null;
  chromeWarm = pkgs.writeText "chrome-warm.json" (
    builtins.toJSON {
      external_crx = ./chrome-warm/extension.crx;
      external_version = (lib.importJSON ./chrome-warm/manifest.json).version;
    }
  );
in
{
  programs.google-chrome = {
    enable = true;
    package = pkgs.google-chrome.overrideAttrs (previous: {
      # nixpkgs also adds a separate, obsolete feature switch on Wayland.
      installPhase =
        lib.replaceString " --enable-features=WaylandWindowDecorations " " "
          previous.installPhase;
      # makeWrapper emits shell code per path, even for nonexistent lib64 and bin directories.
      preInstall = (previous.preInstall or "") + ''
        for var in rpath binpath; do
          IFS=: read -ra dirs <<< "''${!var}"
          unset "$var"
          for dir in "''${dirs[@]}"; do addToSearchPath "$var" "$dir"; done
        done
      '';
      postInstall =
        (previous.postInstall or "")
        + ''
          install -Dm644 ${chromeWarm} \
            $out/share/google/chrome/extensions/hldjjbpflihgcbcpfdnegkclidfmndfj.json
        ''
        + lib.optionalString (chromeVaapi != null) ''
          wrapProgram "$out/bin/google-chrome-stable" --set LIBVA_DRIVERS_PATH ${chromeVaapi}/lib/dri
        '';
    });
    commandLineArgs = [
      "--disable-features=WebUIOmniboxDynamicAiModeButton"
      # Enable WebGPU on AMD while keeping GL for hardware video decoding.
      "--enable-features=AcceleratedVideoEncoder,ForceEnableWebGpuInterop"
    ];
  };

  xdg.mimeApps.defaultApplications = {
    "text/html" = "google-chrome.desktop";
    "application/xhtml+xml" = "google-chrome.desktop";
    "x-scheme-handler/http" = "google-chrome.desktop";
    "x-scheme-handler/https" = "google-chrome.desktop";
    "x-scheme-handler/mailto" = "google-chrome.desktop";
  };
}
