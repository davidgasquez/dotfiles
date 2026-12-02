{ inputs, pkgs, ... }:

let
  extensions = inputs.obsidian-extensions.legacyPackages.${pkgs.stdenv.hostPlatform.system};
in
{
  # Electron uses gio to move files to the system Trash.
  home.packages = [ pkgs.glib.bin ];

  programs.obsidian = {
    enable = true;
    cli.enable = true;

    vaults = {
      personal.target = "projects/personal";
      handbook.target = "projects/handbook";
    };

    defaultSettings = {
      app = {
        alwaysUpdateLinks = true;
        showInlineTitle = false;
        showUnsupportedFiles = true;
      };
      appearance = {
        monospaceFontFamily = "JetBrains Mono";
        showRibbon = false;
        textFontFamily = "Inter";
      };
      themes = [ extensions.obsidianThemes.catppuccin ];
      communityPlugins = [
        extensions.obsidianPlugins.obsidian-git
        {
          pkg = extensions.obsidianPlugins.obsidian-style-settings;
          settings."catppuccin-theme-settings@@catppuccin-theme-dark" = "ctp-frappe";
        }
      ];
      corePlugins = [
        "backlink"
        "bases"
        "bookmarks"
        "canvas"
        "command-palette"
        "daily-notes"
        "editor-status"
        "file-explorer"
        "file-recovery"
        "footnotes"
        "global-search"
        "graph"
        "note-composer"
        "outgoing-link"
        "outline"
        "page-preview"
        "properties"
        "slash-command"
        "switcher"
        "tag-pane"
        "templates"
        "word-count"
      ];
    };
  };
}
