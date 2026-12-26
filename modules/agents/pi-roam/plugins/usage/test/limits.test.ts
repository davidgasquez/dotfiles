import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { antigravityWindows, codexWindows, makeLimits } from "../limits.ts";

it("selects Codex's main allowance, honors durations and converts epoch seconds", () => {
  const rateLimits = { limitId: "another-model", primary: { usedPercent: 1 } };
  assert.deepEqual(codexWindows({ rateLimits }), []);
  const codex = {
    primary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1800000000 },
    secondary: { usedPercent: 102, windowDurationMins: 300, resetsAt: 0 },
  };
  assert.deepEqual(codexWindows({ rateLimits, rateLimitsByLimitId: { codex } }), [
    { name: "Weekly", left: 88, reset: 1800000000000 },
    { name: "5h", left: 0, reset: null },
  ]);
  const primary = { usedPercent: 0, windowDurationMins: null };
  assert.deepEqual(codexWindows({ rateLimits: { primary, secondary: { usedPercent: 3 } } }), [
    { name: "Primary", left: 100, reset: null },
    { name: "Secondary", left: 97, reset: null },
  ]);
});

it("keeps Antigravity pools separate and omits missing readings and epoch resets", () => {
  const groups = [
    { buckets: [
      { id: "gemini-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
      { id: "gemini-weekly", window: "weekly" },
    ] },
    { buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.29, reset_time: "2027-01-01T00:00:00Z" }] },
  ];
  const command = { data: { groups } };
  assert.deepEqual(antigravityWindows({ status: "SUCCESS", command }), [
    { name: "Gemini · 5h", left: 100, reset: null },
    { name: "Claude/GPT · Weekly", left: 29, reset: Date.UTC(2027, 0, 1) },
  ]);
  assert.deepEqual(antigravityWindows({ status: "ERROR", command }), []);
});

it("shares in-flight CLI reads, caches per source and allows manual refresh", async t => {
  const dir = mkdtempSync(join(tmpdir(), "usage-"));
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); });
  process.env.PATH = dir; // Never use a real login.
  writeFileSync(join(dir, "codex"), `#!${process.execPath}
    import { createInterface } from "node:readline";
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (method === "initialize") console.log(JSON.stringify({ id, result: {} }));
      if (method === "account/rateLimits/read") {
        const rateLimits = { primary: { usedPercent: 75, windowDurationMins: 300 } };
        console.log(JSON.stringify({ id, result: { rateLimits, accountId: "private" } }));
      }
    }`, { mode: 0o700 });
  const stderr = t.mock.method(process.stderr, "write", () => true);
  const read = makeLimits();
  const first = read("codex", false);
  assert.equal(first, read("codex", true));
  const result = await first;
  assert.deepEqual(result, { checked: result.checked, windows: [{ name: "5h", left: 25, reset: null }], unavailable: false });
  assert.equal(await read("codex", false), result);
  assert.equal((await read("antigravity", false)).unavailable, true);
  assert.notEqual(await read("codex", true), result);
  const cached = await read("codex", false);
  rmSync(join(dir, "codex"));
  t.mock.method(Date, "now", () => cached.checked + 5 * 60_000);
  const stale = await read("codex", false);
  assert.deepEqual(stale, { ...cached, unavailable: true });
  assert.equal(await read("codex", false), stale);
  assert.deepEqual(stderr.mock.calls.map(call => String(call.arguments[0]).replace(/ms=\d+/, "ms=0")), [
    "david.usage: task=refresh_codex_limits outcome=success ms=0\n",
    "david.usage: task=refresh_antigravity_limits outcome=error ms=0\n",
    "david.usage: task=refresh_codex_limits outcome=success ms=0\n",
    "david.usage: task=refresh_codex_limits outcome=error ms=0\n",
  ]);
});
