{ inputs, pkgs, ... }:

{
  imports = [ inputs.memex.homeManagerModules.default ];

  programs.memex = {
    enable = true;
    package = inputs.memex.packages.${pkgs.stdenv.hostPlatform.system}.memex.overrideAttrs (old: {
      buildInputs = old.buildInputs ++ [
        pkgs.oniguruma
        pkgs.sqlite
        pkgs.zstd
      ];
    });
  };
}
