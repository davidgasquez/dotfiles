{
  inputs,
  osConfig,
  pkgs,
  ...
}:

{
  imports = [ ./projects-pull.nix ];

  _module.args.llmAgents = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system};

  manual.manpages.enable = osConfig.documentation.enable;

  home.packages = with pkgs; [
    bat
    gnumake
    jq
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
  programs.zsh = {
    enable = true;
    autocd = true;
    autosuggestion.enable = true;
    syntaxHighlighting.enable = true;
    history.size = 50000;
    completionInit = ''
      autoload -Uz compinit
      if [[ -f ~/.zcompdump && ~/.zcompdump -nt /run/current-system && ~/.zcompdump -nt /etc/profiles/per-user/$USER ]]; then
        compinit -C
      else
        compinit
      fi
    '';
    initContent = ''
      bindkey '^[[1;3D' backward-word
      bindkey '^[[1;3C' forward-word
      bindkey '^[[1;5D' backward-word
      bindkey '^[[1;5C' forward-word
    '';
    shellAliases = {
      cat = "bat -pp";
      la = "eza -la";
      tree = "eza --tree";
    };
  };
  programs.eza = {
    enable = true;
    icons = "always";
    colors = "auto";
  };
  programs.fzf.enable = true;
  programs.zoxide.enable = true;
  programs.starship.enable = true;
}
