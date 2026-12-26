{
  config,
  lib,
  pkgs,
  ...
}:

{
  programs.zed-editor = {
    enable = true;
    mutableUserSettings = false;
    mutableUserKeymaps = false;
    mutableUserTasks = false;
    extensions = [
      "csv"
      "env"
      "git-firefly"
      "html"
      "ini"
      "lua"
      "make"
      "nix"
      "sql"
      "toml"
    ];
    extraPackages = [ pkgs.nil ];
    userSettings = {
      cli_default_open_behavior = "new_window";
      restore_on_startup = "launchpad";
      diff_view_style = "unified";
      remove_trailing_whitespace_on_save = true;
      project_panel.dock = "left";
      session.trust_all_worktrees = true;
      ui_font_family = config.gtk.font.name;
      ui_font_size = 16;
      buffer_font_family = "JetBrains Mono";
      buffer_font_size = 15;
      lsp.nil.settings.nix.flake.autoArchive = true;
      languages.Nix.language_servers = [
        "nil"
        "!nixd"
      ];
    };
    userKeymaps = [
      {
        context = "Editor && mode == full";
        bindings."ctrl-shift-s" = [
          "task::Spawn"
          { task_name = "Generate Commit and Push"; }
        ];
      }
      {
        context = "Workspace || Terminal";
        bindings = {
          "ctrl-shift-a" = [
            "task::Spawn"
            { task_name = "Open Project in T3 Code"; }
          ];
          "ctrl-_" = [
            "task::Spawn"
            { task_name = "Open External Terminal"; }
          ];
        };
      }
      {
        context = "Editor";
        bindings = {
          "ctrl-ç" = [
            "editor::ToggleComments"
            { advance_downwards = false; }
          ];
          "ctrl-shift-up" = "editor::MoveLineUp";
          "ctrl-shift-down" = "editor::MoveLineDown";
        };
      }
    ];
    userTasks = [
      {
        label = "Generate Commit and Push";
        command = lib.getExe config.programs.pi-coding-agent.package;
        args = [
          "--thinking"
          "low"
          "--print"
          "\"split work into atomic commits and push\""
        ];
        cwd = "$ZED_WORKTREE_ROOT";
        reveal = "no_focus";
        hide = "on_success";
        show_summary = false;
        show_command = false;
        save = "all";
      }
      {
        label = "Open Project in Pi Roam";
        command = "open-pi-roam-project";
        cwd = "$ZED_WORKTREE_ROOT";
        reveal = "never";
        hide = "on_success";
        show_summary = false;
        show_command = false;
      }
      {
        label = "Open Project in T3 Code";
        command = "open-t3-project";
        shell.program = "/bin/sh";
        cwd = "$ZED_WORKTREE_ROOT";
        reveal = "never";
        hide = "on_success";
        show_summary = false;
        show_command = false;
      }
      {
        label = "Open External Terminal";
        command = lib.getExe config.programs.ghostty.package;
        args = [ "+new-window" ];
        cwd = "$ZED_WORKTREE_ROOT";
        reveal = "never";
        hide = "on_success";
        show_summary = false;
        show_command = false;
      }
    ];
  };
}
