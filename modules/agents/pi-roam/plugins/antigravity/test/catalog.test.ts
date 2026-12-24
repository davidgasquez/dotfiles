import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { BACKGROUND_CONTEXT as context, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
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

test("a base slug before or after its variants keeps its label and all valid efforts", () => {
  const lines = ["a\tBase", "a-low\tVariant (Low)", "a-high\tVariant (High)", "b-high\t(High)"];
  const rows = parseModels(lines.join("\n"));
  assert.deepEqual(parseModels(lines.reverse().join("\n")), rows);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Base");
  assert.equal(rows[0].reasoning, true);
  assert.equal(rows[0].thinkingLevelMap?.low, "low");
  assert.equal(rows[0].thinkingLevelMap?.high, "high");
});

test("authorization waits for startup; superseded, cancelled and failed refreshes never report stale success", async t => {
  const dir = mkdtempSync(join(tmpdir(), "agy-catalog-"));
  const path = process.env.PATH;
  process.env.PATH = dir;
  t.after(() => { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); });
  const mode = (value: string) => writeFileSync(join(dir, "mode"), value);
  const wait = async (file: string) => {
    const signal = AbortSignal.timeout(5000);
    while (!existsSync(join(dir, file))) await delay(10, undefined, { signal });
  };
  writeFileSync(join(dir, "agy"), `#!${process.execPath}
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    const dir = import.meta.dirname;
    const mode = readFileSync(dir + "/mode", "utf8");
    if (mode === "fail") process.exit(1);
    if (mode === "startup") {
      const timer = setInterval(() => {
        if (!existsSync(dir + "/release")) return;
        clearInterval(timer);
        console.log("one\\tFirst");
      }, 10);
    }
    else if (mode === "ready") console.log("two\\tSecond");
    else {
      process.on("SIGTERM", () => { writeFileSync(dir + "/" + mode + "-stopped", ""); process.exit(0); });
      writeFileSync(dir + "/" + mode, "");
      setInterval(() => {}, 1000);
    }`, { mode: 0o700 });
  mode("startup");
  const n = await kindServer({ name: agyPlugin.name, root: resolve(import.meta.dirname, ".."), server }, AntigravityModels, context);
  t.after(() => n.close());
  const owner = (await n.things.persons(context)).find(person => person.owner)!;
  const session = ids.session("local");
  const workspace = await n.workspace(session);
  const by = { kind: "person", person: owner.person } as const;
  const thing = await n.things.make({ kind: AntigravityModels.name, name: "Antigravity", workspace, input: {}, by }, context);
  await n.holding({ ...by, name: "Owner" }, workspace, thing, async (ref, ctx) => {
    await n.holding({ kind: "worker", session }, workspace, thing, async (worker, context) => {
      assert.equal(worker.cli.value, "checking");
      const authorization = worker.authorize!({}, context);
      writeFileSync(join(dir, "release"), "");
      await authorization;
    });
    await until(ref.models, m => m.rows[0]?.model === "one", ctx);
    mode("old");
    const old = assert.rejects(ref.refreshModels!({}, ctx), { code: agyPlugin.id("superseded") });
    await wait("old");
    mode("ready");
    await ref.refreshModels!({}, ctx);
    await old;
    await wait("old-stopped");
    await until(ref.models, m => m.rows[0]?.model === "two", ctx);
    const stamp = ref.modelsRefreshedAt.value;
    assert.equal(stamp.kind, "refreshed");

    mode("cancel");
    const cancel = new AbortController();
    const cancelled = assert.rejects(ref.refreshModels!({}, withAbortSignal(cancel.signal, ctx)));
    await wait("cancel");
    cancel.abort();
    await cancelled;
    await wait("cancel-stopped");
    mode("fail");
    await assert.rejects(ref.refreshModels!({}, ctx), { code: agyPlugin.id("unavailable") });
    assert.equal(ref.cli.value, "ready");
    assert.equal(ref.models.value.rows[0]?.model, "two");
    assert.deepEqual(ref.modelsRefreshedAt.value, stamp);
  });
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
