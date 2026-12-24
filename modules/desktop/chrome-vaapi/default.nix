{
  stdenv,
  mesa,
  meson,
  ninja,
  pkg-config,
  python3,
  bison,
  flex,
  libdrm,
  libva,
  expat,
  zlib,
  zstd,
  elfutils,
  glslang,
}:
# Private VA-API driver for Chrome only. Use the system Mesa source, but build
# just RadeonSI video, not another graphics stack.
stdenv.mkDerivation {
  pname = "chrome-radeonsi-vaapi";
  inherit (mesa) src version;
  patches = [ ./chrome-h264.patch ];
  nativeBuildInputs = [
    meson
    ninja
    pkg-config
    bison
    flex
    glslang
    (python3.withPackages (ps: [
      ps.mako
      ps.pyyaml
      ps.packaging
      ps.ply
    ]))
  ];
  buildInputs = [
    libdrm
    libva
    expat
    zlib
    zstd
    elfutils
  ];
  mesonFlags = [
    "-Dauto_features=auto"
    "-Db_ndebug=true"
    "-Dplatforms="
    "-Dopengl=false"
    "-Dgles1=disabled"
    "-Dgles2=disabled"
    "-Degl=disabled"
    "-Dglx=disabled"
    "-Dgbm=disabled"
    "-Dgallium-drivers=radeonsi"
    "-Dvulkan-drivers="
    "-Damd-use-llvm=false"
    "-Dllvm=disabled"
    "-Dgallium-va=enabled"
    # Chrome 159 divides by the reported AV1 segment size (zero on Navi 31).
    # Keep AV1 decoding, but only advertise H.264 for hardware encoding.
    "-Dvideo-codecs=h264enc,h264dec,h265dec,av1dec,vp9dec,jpegdec,mpeg12dec,vc1dec"
  ];
}
