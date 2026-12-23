import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { decide, turn } from "../acp.ts";

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "agy-test-"));
  const script = readFileSync(new URL("./fake-agy.mjs", import.meta.url), "utf8");
  writeFileSync(join(cwd, "agy"), `#!${process.execPath}\n${script}`, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = cwd; // Never fall through to a real CLI.
  t.after(() => {
    process.env.PATH = path;
    rmSync(cwd, { force: true, recursive: true });
  });
  const frames = () => readFileSync(join(cwd, "frames"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const events: string[] = [];
  const controller = new AbortController();
  const input: Parameters<typeof turn>[0] = {
    cwd, model: "new", effort: "high", text: "  Actual input\n🌍", signal: controller.signal,
    async onSession(id) {
      await delay(25);
      events.push(`session:${id}`);
      writeFileSync(join(cwd, "saved"), id);
    },
    onActivity: label => events.push(`activity:${label}`),
    onThought: text => events.push(`thought:${text}`),
    onText: text => events.push(`text:${text}`),
    async permission({ title, detail }) {
      events.push(`${title} ${JSON.parse(detail).command}`);
      return true;
    },
  };
  return { frames, events, controller, input };
}

test("one native prompt after persisting the session, with client tools disabled and one-shot approval", async t => {
  const { frames, events, input } = fixture(t);
  await turn(input);
  assert.deepEqual(events, ["session:native", "thought:thinking", "activity:Run command", "Execute? echo hello", "text:Hello!"]);
  const log = frames();
  assert.deepEqual(log.map(f => f.method), ["initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/prompt", undefined, undefined]);
  assert.deepEqual(log[0].params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  assert.deepEqual(log[1].params, { cwd: input.cwd, mcpServers: [] });
  assert.deepEqual(log[2].params, { sessionId: "native", configId: "model", value: "new" });
  assert.deepEqual(log[3].params, { sessionId: "native", configId: "thought_level", value: "high" });
  assert.deepEqual(log[4].params, { sessionId: "native", prompt: [{ type: "text", text: input.text }] });
  assert.equal(log[5].error.code, -32601);
  assert.deepEqual(log[6].result.outcome, { outcome: "selected", optionId: ":allow_once" });
});

test("a CLI without systemPrompt.append never gets the instructions as a user message", async t => {
  const { frames, input } = fixture(t);
  writeFileSync(join(input.cwd, "legacy-cli"), "");
  await turn({ ...input, systemPrompt: "Only in ACP metadata" });
  assert.equal(frames()[1].params._meta, undefined);
  assert(!JSON.stringify(frames()).includes("Only in ACP metadata"));
  assert.deepEqual(frames()[4].params.prompt, [{ type: "text", text: input.text }]);
});

test("resume without replay; permission UI failure denies once", async t => {
  const { frames, events, input } = fixture(t);
  await turn({ ...input, sessionId: "native", async permission() { throw new Error("offline"); } });
  assert.equal(frames()[1].method, "session/resume");
  assert.equal(frames()[1].params.sessionId, "native");
  assert.equal(frames().at(-1).result.outcome.optionId, ":reject_once");
  assert.deepEqual(events, ["session:native", "thought:thinking", "activity:Run command", "text:Hello!"]);
});

test("no persistent choices, even when the caller would approve", async t => {
  const { frames, events, input } = fixture(t);
  writeFileSync(join(input.cwd, "persistent-only"), "");
  await turn(input);
  assert.deepEqual(frames().at(-1).result.outcome, { outcome: "cancelled" });
  assert(!events.some(e => e.startsWith("Execute?")));
});

test("only this bridge's read-only tool search is automatically allowed, once per request", async t => {
  const { input } = fixture(t);
  let prompts = 0;
  input.permission = async () => { prompts++; return false; };
  const args = { query: "", toolSummary: "List Pi Roam tool namespaces" };
  const name = "mcp_pi-roam_tool_search";
  const search = { name, title: `Run ${name}`, kind: "other", args, rawInput: args };
  const options = ["allow_always", "allow_once", "reject_once"].map(kind => ({ kind, optionId: `:${kind}` }));
  const request = { sessionId: "native", toolCall: search, options };
  const deny = { outcome: { outcome: "selected", optionId: ":reject_once" } };
  assert.deepEqual(await decide(input, request), deny); // No injected bridge.
  input.tools = async () => ({ content: [] });
  for (const query of ["", "workspaces"]) {
    const values = { ...args, query };
    assert.deepEqual(await decide(input, { ...request, toolCall: { ...search, args: values, rawInput: values } }),
      { outcome: { outcome: "selected", optionId: ":allow_once" } });
  }
  assert.deepEqual(await decide(input, { ...request, options: options.slice(0, 1) }), { outcome: { outcome: "cancelled" } });
  assert.equal(prompts, 1);
  const others = [
    { name: "mcp_pi-roam_tool_call", title: "Run mcp_pi-roam_tool_call" },
    { name: "mcp_foreign_tool_search" }, { kind: "execute" }, { name: "run_command" },
    { rawInput: { CommandLine: "echo hello" } }, { args: { name: "bash", arguments: {} } },
  ];
  for (const change of others) {
    assert.deepEqual(await decide(input, { ...request, toolCall: { ...search, ...change } }), deny);
  }
  assert.equal(prompts, 1 + others.length);
});

test("missing CLI rejects cleanly", async t => {
  const { input } = fixture(t);
  rmSync(join(input.cwd, "agy"));
  await assert.rejects(turn(input), /ENOENT/);
});

test("no fallback or prompt after missing or mismatched resume", async t => {
  const { frames, input } = fixture(t);
  await assert.rejects(turn({ ...input, sessionId: "lost" }), /Could not resume/);
  await assert.rejects(turn({ ...input, sessionId: "wrong" }), /different session/);
  assert.deepEqual(frames().map(f => f.method), ["initialize", "session/resume", "initialize", "session/resume"]);
});

test("unsupported model, stale effort or failed persistence prevents sending", async t => {
  const { frames, input } = fixture(t);
  await assert.rejects(turn({ ...input, model: "unknown" }), /Unsupported agy model/);
  await assert.rejects(turn({ ...input, effort: "low" }), /Unsupported agy thought_level/);
  await assert.rejects(turn({ ...input, async onSession() { throw new Error("write failed"); } }), /write failed/);
  assert(!frames().some(f => f.method === "session/prompt"));
});

test("cancel pending permission without granting or closing the session", async t => {
  const { frames, input, controller } = fixture(t);
  await assert.rejects(turn({ ...input, async permission() {
    controller.abort();
    return true;
  } }), { name: "AbortError" });
  assert.equal(frames().at(-1).method, "session/cancel");
  assert(!frames().some(f => f.result));
});
