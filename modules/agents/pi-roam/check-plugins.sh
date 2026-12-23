#!/usr/bin/env bash
# Test the checkout against the flake's actual Roam runtime, not stale per-plugin installs.
set -euo pipefail
cd "$(dirname "$0")/../../.."
roam=$(nix build --no-link --print-out-paths .#pi-roam)
export PATH="$roam/bin:$roam/lib/pi-roam/node/bin:$PATH"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Browser tests also load sibling plugins. Keep TypeScript output and test edits off the live Pi.
tar -C modules/agents/pi-roam --exclude=node_modules -cf - plugins | tar -C "$work" -xf -
ln -s "$roam/lib/pi-roam/node_modules" "$work/node_modules"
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
  export TEST_THEME="$PWD/catppuccin" TEST_FAST="$PWD/fast-sessions"
fi
node --import @earendil-works/pi-roam/v1/testing/register --test --test-concurrency=3 \
  --test-timeout=120000 '*/test/*.test.ts' '*/test/*.test.mjs' '*/*.test.mjs'
