{
  config,
  inputs,
  pkgs,
  ...
}:

let
  inherit (inputs.self.packages.${pkgs.stdenv.hostPlatform.system}) pi-roam;
in
{
  home.packages = [ pi-roam ];
  xdg.dataFile."pi-roam/playwright-core".source = pi-roam.playwright-core;
  xdg.dataFile."pi-roam/rsvg-convert".source = "${pkgs.librsvg}/bin/rsvg-convert";

  # Markdown extraction runs locally, outside the worker's plugin bundle.
  xdg.dataFile."pi-roam/defuddle".source = "${pkgs.defuddle}/lib/node_modules/defuddle";

  xdg.configFile = {
    # Edit in the checkout and use Roam's Apply without a system rebuild.
    "pi/plugins".source =
      config.lib.file.mkOutOfStoreSymlink "/etc/nixos/modules/agents/pi-roam/plugins";
    "pi/server/default/keybindings.json".source = ./keybindings.json;
    "pi/server/default/pi.json".source = ./pi.json;
  };
}
