import assert from "node:assert/strict";
import { mkdir, symlink, truncate, writeFile } from "node:fs/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { TEST_MODEL_PROVIDER, builtInPlugin, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { maxBytes } from "../media.ts";

it("checks regular files and symlink targets on the conversation machine", { timeout: 60000 }, async t => {
  const plugin = import.meta.dirname + "/..";
  const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const machine = await server.host.root(async root =>
      (await root.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId, ctx);
    const folder = server.home as FolderPath;
    await writeFile(folder + "/image.png", "");
    await writeFile(folder + "/big.png", "");
    await truncate(folder + "/big.png", maxBytes + 1);
    await mkdir(folder + "/directory.png");
    await symlink("image.png", folder + "/alias.png");
    await symlink("big.png", folder + "/oversize.png");
    await symlink("absent", folder + "/broken.png");
    const harness = await testHarness(server, { plugins: [builtInPlugin("environments"), plugin], location: { machine, folder } }, ctx);
    try {
      const paths = ["alias.png", "directory.png", "oversize.png", "broken.png", "https://example.com/image.png"];
      const code = `const results = [];
        for (const path of ${JSON.stringify(paths)}) {
          try { results.push((await tools.local__inline_media__show({path})).path); }
          catch { results.push(null); }
        }
        return results;`;
      harness.respond([
        fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxText("Done.")]),
      ]);
      const stderr = t.mock.method(process.stderr, "write");
      await harness.ask("Check previews", ctx);
      const diagnostics = stderr.mock.calls.map(call => String(call.arguments[0]))
        .filter(line => line.startsWith("local.inline-media:"));
      assert.equal(diagnostics.length, paths.length);
      assert.match(diagnostics[0]!, /^local\.inline-media: task=show outcome=success ms=\d+\n$/);
      for (const line of diagnostics.slice(1)) assert.match(line, /^local\.inline-media: task=show outcome=error ms=\d+\n$/);
      const result = harness.results()[0]!.text;
      assert.deepEqual(JSON.parse(result.slice(result.indexOf("["))), [folder + "/alias.png", null, null, null, null]);
    } finally { await harness.close(ctx); }
  } finally { await server.close(ctx); }
});
