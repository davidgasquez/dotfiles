{
  config,
  lib,
  pkgs,
  ...
}:

let
  zshPkg = if config.programs.zsh.package != null then config.programs.zsh.package else pkgs.zsh;

  # Generate an unmodified upstream Zsh hook at build time and precompile it
  # with the configured Zsh so interactive startup avoids spawning subshells.
  mkZshHook =
    name: generateCmd:
    pkgs.runCommand "zsh-hook-${name}"
      {
        nativeBuildInputs = [ zshPkg ];
      }
      ''
        export HOME="$TMPDIR"
        mkdir -p "$out"
        {
          ${generateCmd}
        } > "$out/${name}.zsh"
        test -s "$out/${name}.zsh"
        zsh -fc 'zcompile -R -- "$1"' _ "$out/${name}.zsh"
      '';

  zoxideHook = mkZshHook "zoxide" "${lib.getExe config.programs.zoxide.package} init zsh ${lib.escapeShellArgs config.programs.zoxide.options}";

  starshipHook = mkZshHook "starship" "${lib.getExe config.programs.starship.package} init zsh --print-full-init";

  direnvHook = mkZshHook "direnv" "${lib.getExe config.programs.direnv.package} hook zsh";

  compiledSyntaxHighlighting =
    let
      pkg = pkgs.zsh-syntax-highlighting;
    in
    pkgs.runCommand "${pkg.pname}-zwc-${pkg.version}"
      {
        nativeBuildInputs = [ zshPkg ];
      }
      ''
        cp -r --no-preserve=mode ${pkg} "$out"
        find "$out/share/zsh-syntax-highlighting" -type f -name '*.zsh' -exec \
          zsh -fc 'setopt err_exit; for f in "$@"; do zcompile -R -- "$f"; done' _ {} +
      '';
in
{
  programs.zsh = {
    enable = true;
    autocd = true;
    # Scope C collation to stock compinit without changing shell locale or compaudit.
    completionInit = "autoload -U compinit && LC_COLLATE=C compinit";
    autosuggestion.enable = true;
    # Bind autosuggestion widgets once on the first prompt instead of every precmd.
    localVariables.ZSH_AUTOSUGGEST_MANUAL_REBIND = "1";
    syntaxHighlighting = {
      enable = true;
      package = compiledSyntaxHighlighting;
    };
    history.size = 50000;
    initContent = lib.mkMerge [
      # Resolve duplicate profile links before compinit scans fpath.
      (lib.mkOrder 550 ''
        fpath=("''${fpath[@]:A}")
        bindkey '^[[1;3D' backward-word
        bindkey '^[[1;3C' forward-word
        bindkey '^[[1;5D' backward-word
        bindkey '^[[1;5C' forward-word
      '')
      (lib.mkIf config.programs.zoxide.enable (
        lib.mkOrder 851 ''
          source ${zoxideHook}/zoxide.zsh
        ''
      ))
      (lib.mkIf config.programs.starship.enable (
        lib.mkOrder 990 ''
          if [[ "$TERM" != "dumb" && "$TERM" != "linux" ]]; then
            source ${starshipHook}/starship.zsh
          fi
        ''
      ))
      (lib.mkIf config.programs.direnv.enable (
        lib.mkOrder 1010 ''
          source ${direnvHook}/direnv.zsh
        ''
      ))
    ];
    shellAliases = {
      cat = "bat -pp";
      la = "eza -la";
      tree = "eza --tree";
    };
  };

  programs.zoxide.enableZshIntegration = false;
  programs.starship.enableZshIntegration = false;
  programs.direnv.enableZshIntegration = false;
}
