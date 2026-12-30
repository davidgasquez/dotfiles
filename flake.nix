{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    llm-agents.url = "github:numtide/llm-agents.nix";
    pi-roam = {
      url = "github:AodhanHayter/pi-roam-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    nix-t3code.url = "github:limwa/nix-t3code";
    nix-openclaw-tools = {
      url = "github:openclaw/nix-openclaw-tools";
      flake = false;
    };
    hex = {
      url = "github:anomalyco/hex/v3.9.1";
      flake = false;
    };
    hypruse = {
      url = "github:IlyasKhallouki/hypruse";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    catppuccin = {
      url = "github:catppuccin/nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    catppuccin-palette = {
      url = "github:catppuccin/palette";
      flake = false;
    };
    obsidian-extensions = {
      url = "github:karaolidis/nix-obsidian-extensions";
      flake = false;
    };
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    nixos-hardware = {
      url = "github:NixOS/nixos-hardware";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    inputs@{ nixpkgs, ... }:
    let
      inherit (nixpkgs) lib;
      forAllSystems = lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
      ];
      mkHost =
        name:
        lib.nixosSystem {
          specialArgs = { inherit inputs; };
          modules = [
            inputs.home-manager.nixosModules.home-manager
            ./hosts/common.nix
            ./hosts/${name}/configuration.nix
            {
              networking.hostName = name;
              home-manager.users.david.imports = [ ./hosts/${name}/home.nix ];
            }
          ];
        };
    in
    {
      formatter = forAllSystems (system: nixpkgs.legacyPackages.${system}.nixfmt);

      packages = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          openclaw = "${inputs.nix-openclaw-tools}/nix/pkgs";
          inherit (inputs.llm-agents.packages.${system}) qmd;
        in
        {
          gogcli = pkgs.callPackage "${openclaw}/gogcli.nix" { };
          wacli = pkgs.callPackage "${openclaw}/wacli.nix" { };
          slacrawl = pkgs.callPackage ./modules/desktop/slacrawl.nix { };
          qmd = pkgs.symlinkJoin {
            inherit (qmd) name meta;
            paths = [ qmd ];
            nativeBuildInputs = [ pkgs.makeWrapper ];
            postBuild = ''
              wrapProgram "$out/bin/qmd" --set-default QMD_SKILLS_DIR "${qmd}/share/skills/qmd"
            '';
          };
        }
      );

      nixosConfigurations = lib.genAttrs [ "helix" "tau" "zephyr" ] mkHost;
    };
}
