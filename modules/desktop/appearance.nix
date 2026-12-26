{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:

let
  inherit (config.gtk) font;
  inherit (config.catppuccin) flavor;
  palette = (lib.importJSON "${inputs.catppuccin-palette}/palette.json").${flavor}.colors;
  starshipPalette = "catppuccin_${flavor}";
  qtSettings = {
    Appearance.icon_theme = config.gtk.iconTheme.name;
    Fonts = {
      general = "\"${font.name},${toString font.size}\"";
      fixed = "\"JetBrains Mono,11\"";
    };
  };
in
{
  _module.args = {
    inherit palette;
    accent = palette.${config.catppuccin.accent};
  };

  catppuccin = {
    enable = true;
    autoEnable = false;
    flavor = "frappe";
    sources.cursors = pkgs.catppuccin-cursors;
    gtk.icon.enable = true;
    cursors = {
      enable = true;
      accent = "light";
    };
    ghostty.enable = true;
    zed.enable = true;
    kvantum.enable = true;
    mako.enable = true;
    waybar.enable = true;
  };

  programs.starship.settings = {
    palette = starshipPalette;
    palettes.${starshipPalette} = lib.mapAttrs (_: color: color.hex) palette;
  };

  home.pointerCursor = {
    enable = true;
    size = 24;
    gtk.enable = true;
    hyprcursor.enable = true;
  };
  gtk = {
    enable = true;
    gtk3.bookmarks = map (dir: "file://${dir}") (
      with config.xdg.userDirs;
      [
        documents
        download
        music
        pictures
        videos
        projects
        publicShare
        templates
      ]
    );
    colorScheme = "dark";
    theme = {
      name = "catppuccin-${flavor}-${config.catppuccin.accent}-standard";
      package = pkgs.catppuccin-gtk.override {
        variant = flavor;
        accents = [ config.catppuccin.accent ];
      };
    };
    gtk4.theme = config.gtk.theme;
    font = {
      name = "Inter";
      size = 11;
    };
  };
  qt = {
    enable = true;
    platformTheme.name = "qtct";
    style.name = "kvantum";
    qt5ctSettings = qtSettings;
    qt6ctSettings = qtSettings;
  };

  services.mako = {
    enable = true;
    settings = {
      font = "${font.name} ${toString font.size}";
      format = "<b>%s</b>\\n<span foreground='${palette.subtext0.hex}'>%b</span>";
      width = 380;
      height = 120;
      margin = 12;
      padding = 12;
      border-size = 1;
      border-radius = 6;
      max-icon-size = 48;
      icon-border-radius = 4;
      max-visible = 3;
      icon-path = lib.concatStringsSep ":" [
        "${config.gtk.iconTheme.package}/share/icons/${config.gtk.iconTheme.name}"
        "${config.gtk.iconTheme.package}/share/icons/Papirus"
        "${config.xdg.dataHome}/icons/hicolor"
        "${config.home.profileDirectory}/share/icons/hicolor"
        "/run/current-system/sw/share/icons/hicolor"
      ];
      default-timeout = 12000;
      "urgency=critical" = {
        border-color = palette.red.hex;
        default-timeout = 0;
        ignore-timeout = true;
      };
    };
  };

}
