{
  config,
  inputs,
  pkgs,
  ...
}:

{
  home.packages = [ inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.pi-roam ];

  xdg.configFile = {
    # Edit in the checkout and use Roam's Apply without a system rebuild.
    "pi/plugins".source =
      config.lib.file.mkOutOfStoreSymlink "/etc/nixos/modules/agents/pi-roam/plugins";
    "pi/server/default/keybindings.json".source = ./keybindings.json;
    "pi/server/default/pi.json".source = ./pi.json;
  };
}
