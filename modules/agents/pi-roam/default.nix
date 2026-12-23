{
  config,
  inputs,
  pkgs,
  ...
}:

{
  home.packages = [ inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.pi-roam ];

  # The Chrome helper runs outside Roam's facet bundler. Use the existing Chrome,
  # not Playwright's browser downloads or a mutable npm install in the checkout.
  xdg.dataFile."pi-roam/playwright-core".source = pkgs.fetchzip {
    url = "https://registry.npmjs.org/playwright-core/-/playwright-core-1.66.1.tgz";
    hash = "sha256-lGGZyW72mVo6KgnT37XYJBe7vlQUfzzShb3OIKrlRpQ=";
  };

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
