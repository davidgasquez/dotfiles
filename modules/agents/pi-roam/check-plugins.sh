#!/usr/bin/env bash
# Test the checkout against the flake's actual Roam runtime, not stale per-plugin installs.
set -euo pipefail
cd "$(dirname "$0")/../../.."
roam=$(nix build --no-link --print-out-paths .#pi-roam)
export PATH="$roam/bin:$roam/lib/pi-roam/node/bin:$PATH"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Browser tests also load sibling plugins. Keep TypeScript output and test edits off the live Pi.
tar -C modules/agents/pi-roam --exclude=node_modules -cf - plugins session-read.test.mjs | tar -C "$work" -xf -
ln -s "$roam/lib/pi-roam/node_modules" "$work/node_modules"
# Use the same helpers as Home Manager, even before activation.
defuddle=$(nix build --no-link --print-out-paths --inputs-from . nixpkgs#defuddle)
playwright=$(nix build --no-link --print-out-paths .#pi-roam.playwright-core)
librsvg=$(nix build --no-link --print-out-paths --inputs-from . nixpkgs#librsvg)
export XDG_DATA_HOME="$work/data"
mkdir -p "$XDG_DATA_HOME/pi-roam"
ln -s "$defuddle/lib/node_modules/defuddle" "$XDG_DATA_HOME/pi-roam/defuddle"
ln -s "$playwright" "$XDG_DATA_HOME/pi-roam/playwright-core"
ln -s "$librsvg/bin/rsvg-convert" "$XDG_DATA_HOME/pi-roam/rsvg-convert"
projects=()
for manifest in "$work"/plugins/*/plugin.json; do
  dir=${manifest%/*}
  pi-roam plugin check "$dir"
  projects+=("$dir")
done
nix shell --inputs-from . nixpkgs#typescript -c tsc --build "${projects[@]}"

cd "$work/plugins"
if [[ ${PI_ROAM_BROWSER_TESTS:-0} == 1 ]]; then
  export CHROMIUM_BIN=${CHROMIUM_BIN:-$(command -v google-chrome)}
  # Roam passes --disable-gpu; headless Chrome also needs an explicit opt-in.
  # Only change the test browser, and keep software rendering on GPU-less hosts.
  for render in /dev/dri/renderD*; do
    [[ -r $render && -w $render ]] || continue
    export TEST_CHROMIUM_BIN=$CHROMIUM_BIN
    export CHROMIUM_BIN="$work/test-chromium"
    cat > "$CHROMIUM_BIN" <<'EOF'
#!/usr/bin/env bash
args=()
for arg in "$@"; do
  [[ $arg == --disable-gpu ]] && arg=--enable-gpu
  args+=("$arg")
done
exec "$TEST_CHROMIUM_BIN" "${args[@]}"
EOF
    chmod +x "$CHROMIUM_BIN"
    break
  done
  export TEST_THEME="$PWD/catppuccin" TEST_FAST="$PWD/fast-sessions"
fi
node --import @earendil-works/pi-roam/v1/testing/register --test --test-concurrency=3 \
  --test-timeout=120000 ../session-read.test.mjs '*/test/*.test.ts' '*/test/*.test.mjs' '*/*.test.mjs'
