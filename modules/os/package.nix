{
  lib,
  rustPlatform,
  gitMinimal,
  coreutils,
  ...
}:
rustPlatform.buildRustPackage {
  pname = "os";
  version = (builtins.fromTOML (builtins.readFile ./Cargo.toml)).package.version;
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./Cargo.lock
      ./Cargo.toml
      ./src
      ./tests
    ];
  };
  cargoLock.lockFile = ./Cargo.lock;
  env.OS_GIT = lib.getExe gitMinimal;
  env.OS_GIT_PATH =
    lib.makeBinPath [
      gitMinimal
      coreutils
    ]
    + ":/run/current-system/sw/bin";
  env.OS_TIMEOUT = "${coreutils}/bin/timeout";
  nativeCheckInputs = [ gitMinimal ];
  meta = {
    description = "NixOS diagnostics and safe system upgrades";
    mainProgram = "os";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
    ];
  };
}
