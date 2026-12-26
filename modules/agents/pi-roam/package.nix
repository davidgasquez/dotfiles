{
  lib,
  stdenv,
  stdenvNoCC,
  fetchzip,
  importNpmLock,
  makeWrapper,
  nodejs_26,
}:

let
  # The binary installer can lag npm. The npm release includes pi-env for every SSH target.
  # To update, copy the lock to a temporary directory, run the following there and copy it back:
  # jq '.packages[""]' package-lock.json > package.json
  # npm install --package-lock-only --ignore-scripts --save-exact @earendil-works/pi-roam@VERSION
  packageLock = lib.importJSON ./package-lock.json;
  package = packageLock.packages."";

  arch =
    {
      x86_64-linux = "x64";
      aarch64-linux = "arm64";
    }
    .${stdenv.hostPlatform.system};
in
stdenvNoCC.mkDerivation {
  pname = "pi-roam";
  version = package.dependencies."@earendil-works/pi-roam";
  dontUnpack = true;
  npmDeps = importNpmLock { inherit package packageLock; };

  # The Chrome helper runs outside Roam's bundler. Share the same core-only
  # download between Home Manager and the isolated plugin tests.
  passthru.playwright-core = fetchzip {
    url = "https://registry.npmjs.org/playwright-core/-/playwright-core-1.66.1.tgz";
    hash = "sha256-lGGZyW72mVo6KgnT37XYJBe7vlQUfzzShb3OIKrlRpQ=";
  };

  nativeBuildInputs = [
    makeWrapper
    nodejs_26
  ];
  # Keep the foreign daemons intact.
  dontFixup = true;

  installPhase = ''
    root=$out/lib/pi-roam
    mkdir -p $out/bin "$root"
    ln -s ${nodejs_26} "$root/node"

    export HOME=$TMPDIR
    cp "$npmDeps"/package*.json .
    npm ci \
      --offline --ignore-scripts --no-audit --no-fund --no-bin-links
    rm -f node_modules/.package-lock.json
    mv node_modules "$root/"
    roam="$root/node_modules/@earendil-works/pi-roam"
    # Roam loads built-in web facets from source. Keep its published plugin types in sync.
    patch -d "$roam" -p1 --fuzz=0 < ${./composer-thinking.patch}
    patch -d "$roam" -p1 --fuzz=0 < ${./composer-drafts.patch}
    cp "$roam/plugins/providers/thinking-mode.d.ts" "$roam/dist/plugins/providers/"

    # pi-ai prices Codex from options, but streamSimple's payload hooks can set
    # the tier. Use the final request for its native fallback, before SSE/WS split.
    # The SDK imports pi-ai directly; the CLI and worker each bundle a copy.
    pricing='if (body?.service_tier !== options?.serviceTier) options = { ...options, serviceTier: body?.service_tier };'
    anchor='const websocketRequestId = codexSessionId || uuidv7();'
    substituteInPlace "$roam/../pi-ai/dist/api/openai-codex-responses.js" --replace-fail "$anchor" "$pricing$anchor"
    anchor='let websocketRequestId=codexSessionId||uuidv7()'
    for chunk in "$roam"/dist/chunks/openai-codex-responses-*.js; do
      substituteInPlace "$chunk" --replace-fail "$anchor" "$pricing$anchor"
    done

    # Personal Pi: agents default to Viewer on live sessions only. Never undo an
    # explicit None. The CLI bundles AccessRules; the test server imports it directly.
    viewer='
      if (who.audience === "agents" && role === NO_ROLE && this.#line(workspace)?.kind === "pi.sessions.session") {
        const allowed = ({at}) => this.reads.roles.get({at, partyKey: parties.own})?.role !== "none";
        if (this.walkOf(workspace)?.every(allowed)) role = { ...NO_ROLE, role: "viewer" };
      }
    '
    anchor='return line2!==void 0&&memo?.set(who,line2,role),role'
    substituteInPlace "$roam/dist/main.js" --replace-fail "$anchor" "$viewer$anchor"
    anchor='if (line !== undefined)
                memo?.set(who, line, role);'
    substituteInPlace "$roam/dist/src/things/access-rules.js" --replace-fail "$anchor" "$viewer$anchor"
    patch -d "$roam" -p1 --fuzz=0 < ${./session-read.patch}
    makeWrapper "$root/node/bin/node" "$out/bin/pi-roam" --add-flags "$roam/dist/pi-roam.js"
    install -Dm644 "$roam/src/web/public/icons/icon-512.png" \
      "$out/share/icons/hicolor/512x512/apps/pi-roam.png"
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    test "$("$out/bin/pi-roam" --version)" = "$version"
    cd "$out/lib/pi-roam"
    test "$(node_modules/@earendil-works/pi-env/bin/pi-env-linux-${arch}/pi-env --version)" = "pi-env $version"
    node/bin/node -e 'require("esbuild").transformSync("const x: number = 1", { loader: "ts" })'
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
