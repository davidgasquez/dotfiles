import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const root = join(import.meta.dirname, "..");

test("Pi's main conversation can discover the Chrome tools; missing pairing never launches a browser", async t => {
  const dir = await mkdtemp(join(tmpdir(), "roam-chrome-"));
  const config = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = dir;
  t.after(async () => {
    if (config === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = config;
    await rm(dir, { recursive: true, force: true });
  });
  const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins: [root] }, ctx);
    try {
      const code = `
        text(await api("local__browser__tools"));
        text(await api("david__browser__tools"));
        text(await tools.local__browser__tools__disconnect({}));
        try { await tools.local__browser__tools__connect({}); } catch (e) { text(String(e)); }
        try { await tools.local__browser__tools__inspect({page: "x"}); } catch (e) { text(String(e)); }
      `;
      h.respond([fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("Done")])]);
      assert.equal((await h.ask("Check Chrome", ctx)).status, "done");
      const result = h.results()[0]!.text;
      assert.match(result, /local__browser__tools__act/);
      assert.match(result, /david__browser__tools__config/);
      assert.doesNotMatch(result, /david__browser__tools__act/);
      assert.match(result, /Chrome is not paired/);
      assert.match(result, /Chrome disconnected/);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});
