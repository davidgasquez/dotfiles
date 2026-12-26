{ buildGoModule, lib }:

buildGoModule (finalAttrs: {
  pname = "os-doctor";
  version = "5.0.0";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.fileFilter (file: file.hasExt "go" || file.name == "go.mod") ./.;
  };
  vendorHash = null;
  env.CGO_ENABLED = 0;
  ldflags = [
    "-s"
    "-w"
    "-X main.version=${finalAttrs.version}"
  ];
  meta = {
    description = "Read-only diagnostics for NixOS and running agent services";
    mainProgram = "os-doctor";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
    ];
  };
})
