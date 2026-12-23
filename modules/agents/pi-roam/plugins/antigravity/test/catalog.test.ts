import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { ids, kindServer, refused } from "@earendil-works/pi-roam/v1/testing";
import { agyPlugin, AntigravityModels } from "../plugin.ts";
import server, { parseModels } from "../server.ts";

test("groups effort variants under one stock model and thinking selector", () => {
  const rows = parseModels("Fetching available models...\r\ngemini-4-neon-high\tGemini Neon (High)\r\n" +
    "\x1b[32mgemini-4-neon-xhigh\x1b[0m\tGemini Neon (XHigh)\r\n");
  assert.deepEqual(rows.map(({ id, name }) => [id, name]), [
    ["gemini-4-neon", "Gemini Neon"],
  ]);
  for (const row of rows) {
    assert.equal(row.api, "antigravity-acp");
    assert.equal(row.provider, "antigravity");
    assert.equal(row.reasoning, true);
    assert.equal(row.thinkingLevelMap?.xhigh, "xhigh");
    assert.equal(row.thinkingLevelMap?.high, "high");
    assert.equal(row.thinkingLevelMap?.medium, null);
    assert.deepEqual(row.input, ["text"]);
  }
});

test("ignores diagnostics, malformed rows and duplicate ids", () => {
  assert.deepEqual(parseModels("Sign in first\n--flag\tbad\n\tmissing\nx\t \nx\textra\tcolumn\n"), []);
  const rows = parseModels("a\tFirst\na\tSecond\n");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.name, "First");
});

test("adding another person blocks existing providers as well as creation", async t => {
  const n = await kindServer({ name: agyPlugin.name, root: resolve(import.meta.dirname, ".."), server }, AntigravityModels, context);
  t.after(() => n.close());
  const owner = (await n.things.persons(context)).find(person => person.owner)!;
  const session = ids.session("local");
  const workspace = await n.workspace(session);
  const make = () => n.things.make({
    kind: AntigravityModels.name, name: "Antigravity", workspace, input: {}, by: { kind: "person", person: owner.person },
  }, context);
  const thing = await make();
  // Share before holding the provider so this test never needs a CLI or a login.
  await n.person("Guest");
  await refused(make(), "forbidden", "blocked");
  await n.holding({ kind: "worker", session }, workspace, thing, async (ref, ctx) => {
    await until(ref.cli, status => status === "blocked", ctx);
    assert.deepEqual(ref.models.value.rows, []);
    await refused(ref.authorize!({}, ctx), "forbidden", "blocked");
  });
});
