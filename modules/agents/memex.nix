{ inputs, pkgs, ... }:

let
  system = pkgs.stdenv.hostPlatform.system;
  memexPkgs = inputs.memex.inputs.nixpkgs.legacyPackages.${system};
in
{
  imports = [ inputs.memex.homeManagerModules.default ];

  programs.memex = {
    enable = true;
    package = inputs.memex.packages.${system}.memex.overrideAttrs (old: {
      buildInputs = old.buildInputs ++ [
        memexPkgs.oniguruma
        memexPkgs.sqlite
        memexPkgs.zstd
      ];
    });
  };
}
