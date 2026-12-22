import assert from "node:assert/strict";
import test from "node:test";
import { icons, parseChoice, parseIcon, monogram } from "../icons.ts";

test("T3-style initials and deterministic color", () => {
  for (const [name, expected] of [["pi roam", "PR"], ["web-server", "WS"], ["orbit", "OT"], ["t3code", "T3"], ["猫", "猫"], ["...", "PR"]]) {
    assert.equal(monogram(name).text, expected);
  }
  assert.deepEqual(monogram(" Foo "), monogram("foo"));
});

test("preserve emoji overrides and reject arbitrary stored URLs", () => {
  for (const icon of [...icons, "👩🏿‍💻", "🇪🇸", "❤️‍🔥", "1️⃣", "✦", null]) assert.equal(parseChoice(icon), icon);
  for (const value of ["brand:example", "https://site.test/a.png", "data:image/svg+xml,<svg/>", "data:image/png;base64,abc", "blob:abc"]) assert.equal(parseChoice(value), undefined);
});

test("invalid input does not spill into the project name", () => {
  for (const value of ["", null, {}, 1, "  ", "\u200d", "\u202e", "🔥🚀", "abc", "a" + "\u0300".repeat(80)]) {
    assert.equal(parseIcon(value), undefined);
  }
});
