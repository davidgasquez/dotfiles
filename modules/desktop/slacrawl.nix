{
  lib,
  stdenv,
  buildGoModule,
  coreutils,
  fetchFromGitHub,
  gitMinimal,
  installShellFiles,
  makeWrapper,
  nodejs,
  writableTmpDirAsHomeHook,
}:

buildGoModule (finalAttrs: {
  pname = "slacrawl";
  version = "0.12.0";

  src = fetchFromGitHub {
    owner = "openclaw";
    repo = "slacrawl";
    tag = "v${finalAttrs.version}";
    hash = "sha256-4UAG/xLQViQPcHqvbsS2kHbMPYJsyZ/Pxs7oCZxh7Mw=";
  };

  vendorHash = "sha256-x71s3C5WONHMokjrqXn6PWXMSGsgPkDjKP43q272MiM=";
  subPackages = [ "cmd/slacrawl" ];

  env = {
    CGO_ENABLED = 0;
    SLACRAWL_NO_UPDATE_CHECK = 1;
  };

  nativeBuildInputs = [
    installShellFiles
    makeWrapper
  ];
  nativeCheckInputs = [
    gitMinimal
    nodejs
    writableTmpDirAsHomeHook
  ];

  ldflags = [
    "-s"
    "-w"
    "-X github.com/openclaw/slacrawl/internal/cli.version=${finalAttrs.version}"
  ];

  postPatch = ''
    substituteInPlace internal/mcpclient/client_test.go \
      --replace-fail /bin/sleep ${lib.getExe' coreutils "sleep"}
  '';

  postInstall = lib.optionalString (stdenv.buildPlatform.canExecute stdenv.hostPlatform) ''
    export HOME="$TMPDIR"
    installShellCompletion --cmd slacrawl \
      --bash <($out/bin/slacrawl completion bash) \
      --zsh <($out/bin/slacrawl completion zsh)
  '';

  postFixup = ''
    wrapProgram "$out/bin/slacrawl" \
      --prefix PATH : ${lib.makeBinPath [ nodejs ]} \
      --set-default SLACRAWL_NO_UPDATE_CHECK 1
  '';

  meta = {
    description = "Mirror Slack history into a locally searchable SQLite archive";
    homepage = "https://github.com/openclaw/slacrawl";
    license = lib.licenses.mit;
    mainProgram = "slacrawl";
    platforms = lib.platforms.linux;
  };
})
