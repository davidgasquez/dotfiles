{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    llm-agents.url = "github:numtide/llm-agents.nix";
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
      mkHost =
        name:
        nixpkgs.lib.nixosSystem {
          specialArgs = { inherit inputs; };
          modules = [
            inputs.home-manager.nixosModules.home-manager
            ./hosts/common.nix
            ./hosts/${name}/configuration.nix
          ];
        };
    in
    {
      formatter = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (
        system: nixpkgs.legacyPackages.${system}.nixfmt
      );

      packages = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system: {
        gogcli =
          nixpkgs.legacyPackages.${system}.callPackage "${inputs.nix-openclaw-tools}/nix/pkgs/gogcli.nix"
            { };
        os-doctor = nixpkgs.legacyPackages.${system}.callPackage ./modules/os-doctor/package.nix { };
        pi-roam = nixpkgs.legacyPackages.${system}.callPackage ./modules/agents/pi-roam/package.nix { };
        slacrawl = nixpkgs.legacyPackages.${system}.callPackage ./modules/desktop/slacrawl.nix { };
      });

      nixosConfigurations = {
        helix = mkHost "helix";
        tau = mkHost "tau";
        zephyr = mkHost "zephyr";
      };
    };
}
