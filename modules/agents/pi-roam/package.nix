{
  lib,
  stdenv,
  stdenvNoCC,
  fetchurl,
  patchelf,
}:

let
  # Update with: curl -fsSLo manifest.json https://dl.earendil.com/pi-roam/stable/manifest.json
  manifest = lib.importJSON ./manifest.json;
  platform =
    {
      x86_64-linux = "linux-x64";
      aarch64-linux = "linux-arm64";
    }
    .${stdenv.hostPlatform.system};
  fetch =
    piece:
    fetchurl {
      url = "https://dl.earendil.com/pi-roam/stable/files/${piece.file}";
      inherit (piece) sha256;
    };
  # Roam copies the matching daemon to each remote machine.
  daemons = map fetch (builtins.attrValues manifest.pieces.piEnv);
in
stdenvNoCC.mkDerivation {
  pname = "pi-roam";
  version = manifest.build;
  src = fetch manifest.pieces.pi-roam;
  sourceRoot = ".";
  nativeBuildInputs = [ patchelf ];
  # Leave the bundled runtime and foreign daemons intact except for Node's loader.
  dontFixup = true;

  installPhase = ''
    root=$out/lib/pi-roam
    mkdir -p $out/bin "$root/node" "$root/pi-env"
    mv bin node_modules "$root/"
    tar -xf ${fetch manifest.pieces.node.${platform}} -C "$root/node"
    for archive in ${lib.escapeShellArgs daemons}; do
      tar -xf "$archive" -C "$root/pi-env"
    done
    patchelf --set-interpreter '${stdenv.cc.bintools.dynamicLinker}' \
      --set-rpath '$ORIGIN/../lib:${lib.makeLibraryPath [ stdenv.cc.cc.lib ]}' "$root/node/bin/node"
    ln -s "$root/bin/pi-roam" $out/bin/pi-roam
    install -Dm644 "$root/node_modules/@earendil-works/pi-roam/src/web/public/icons/icon-512.png" \
      "$out/share/icons/hicolor/512x512/apps/pi-roam.png"
  '';

  meta = {
    description = "Pi Roam server and CLI";
    homepage = "https://pi.dev/roam";
    mainProgram = "pi-roam";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
    ];
  };
}
