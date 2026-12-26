{
  inputs,
  lib,
  osConfig,
  pkgs,
  ...
}:

{
  imports = [
    ./projects-pull.nix
    ./zsh.nix
  ];

  _module.args = {
    flakePackages = inputs.self.packages.${pkgs.stdenv.hostPlatform.system};
    llmAgents = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system};
    networkReady =
      if osConfig.networking.networkmanager.enable then
        "${pkgs.networkmanager}/bin/nm-online --quiet --timeout=60"
      else
        "${pkgs.systemd}/bin/systemctl --system is-active --quiet network-online.target";
  };

  manual.manpages.enable = osConfig.documentation.enable;

  home.stateVersion = lib.mkDefault osConfig.system.stateVersion;
  home.packages = with pkgs; [
    bat
    gnumake
    jq
    nodejs_26
    python3
    (if osConfig.programs.hyprland.enable then ffmpeg else ffmpeg-headless)
    yt-dlp
    ripgrep
  ];

  programs.btop = {
    enable = true;
    settings = {
      save_config_on_exit = false;
      color_theme = "TTY";
      theme_background = false;
    };
  };

  programs.git = {
    enable = true;
    inherit (osConfig.programs.git) package;
    lfs.enable = true;
    ignores = [
      "*.local.*"
      "*.local"
    ];
    settings = {
      user = {
        name = "David Gasquez";
        email = "davidgasquez@gmail.com";
      };
      column.ui = "auto";
      alias = {
        cm = "commit -m";
        st = "status";
      };
      push = {
        autoSetupRemote = true;
        followTags = true;
      };
      pull.rebase = true;
      rebase.autoStash = true;
      init.defaultBranch = "main";
      fetch = {
        prune = true;
        pruneTags = true;
        all = true;
      };
      help.autocorrect = "prompt";
    };
  };
  programs.gh.enable = true;
  programs.eza = {
    enable = true;
    icons = "auto";
  };
  programs.fzf.enable = true;
  programs.zoxide.enable = true;
  programs.starship.enable = true;
}
