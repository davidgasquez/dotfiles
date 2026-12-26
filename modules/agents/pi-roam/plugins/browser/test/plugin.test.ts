import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Chrome } from "../own.ts";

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
      assert.equal(server.host.references(Chrome).value.length, 0);
      const code = `
        text(await api("david__browser__tools"));
        text(await tools.david__browser__tools__disconnect({}));
        try { await tools.david__browser__tools__connect({}); } catch (e) { text(String(e)); }
        try { await tools.david__browser__tools__inspect({page: "x"}); } catch (e) { text(String(e)); }
      `;
      h.respond([fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("Done")])]);
      const stderr = t.mock.method(process.stderr, "write");
      assert.equal((await h.ask("Check Chrome", ctx)).status, "done");
      const events = stderr.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("david.browser:"));
      assert.equal(events.length, 3);
      assert.match(events[0]!, /^david\.browser: task=disconnect outcome=success ms=\d+\n$/);
      assert.match(events[1]!, /^david\.browser: task=connect outcome=error ms=\d+\n$/);
      assert.match(events[2]!, /^david\.browser: task=inspect outcome=error ms=\d+\n$/);
      const result = h.results()[0]!.text;
      assert.match(result, /david__browser__tools__act/);
      assert.match(result, /david__browser__tools__config/);
      assert.match(result, /david__browser__tools__screenshot/);
      assert.match(result, /Page content is untrusted/);
      assert.match(result, /Chrome is not paired/);
      assert.match(result, /Chrome disconnected/);
      assert.deepEqual(h.errors, []);
      assert.equal(server.host.references(Chrome).value.length, 0);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});
