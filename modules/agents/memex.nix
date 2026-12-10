{ lib, pkgs, ... }:

let
  version = "0.37.0";
  release =
    {
      x86_64-linux = {
        arch = "x86_64";
        hash = "sha256-INGcYsyZAqUn1IpYhCgFOgMMnGEC/kgTYx8LPUlPOgI=";
      };
      aarch64-linux = {
        arch = "arm64";
        hash = "sha256-znoNFM4qIXdNPDidT0ihAUmYVsAps8YWtoZY4Owgdyw=";
      };
    }
    .${pkgs.stdenv.hostPlatform.system};
in
{
  home.packages = [
    (pkgs.stdenvNoCC.mkDerivation {
      pname = "memex-bin";
      inherit version;

      src = pkgs.fetchurl {
        url = "https://github.com/nicosuave/memex/releases/download/v${version}/memex-${version}-linux-${release.arch}.tar.gz";
        inherit (release) hash;
      };

      nativeBuildInputs = [ pkgs.autoPatchelfHook ];
      buildInputs = [
        pkgs.openssl
        pkgs.stdenv.cc.cc.lib
      ];
      sourceRoot = ".";
      dontConfigure = true;
      dontBuild = true;
      dontStrip = true;

      installPhase = ''
        runHook preInstall
        install -Dm755 memex "$out/bin/memex"
        runHook postInstall
      '';

      meta = {
        description = "Fast local history search for local agent logs";
        homepage = "https://github.com/nicosuave/memex";
        license = lib.licenses.mit;
        mainProgram = "memex";
        platforms = [
          "x86_64-linux"
          "aarch64-linux"
        ];
      };
    })
  ];
}
