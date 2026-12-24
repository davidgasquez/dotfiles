import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { permission, turn } from "../acp.ts";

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
    cwd, model: "gemini-4-neon", effort: "high", text: "  Actual input\n🌍", signal: controller.signal,
    async onSession(id) {
      await delay(25);
      events.push(`session:${id}`);
      writeFileSync(join(cwd, "saved"), id);
    },
    onActivity: label => events.push(`activity:${label}`),
    onThought: text => events.push(`thought:${text}`),
    onUsage() {},
    onText: text => events.push(`text:${text}`),
  };
  return { frames, events, controller, input };
}

test("one native prompt after persisting the session, with client tools disabled and one-shot approval", async t => {
  const { frames, events, input } = fixture(t);
  await turn(input);
  assert.deepEqual(events, ["session:native", "thought:thinking", "activity:Run command", "text:Hello!"]);
  const log = frames();
  assert.deepEqual(log.map(f => f.method), ["initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/prompt", undefined, undefined]);
  assert.deepEqual(log[0].params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  assert.deepEqual(log[1].params, { cwd: input.cwd, mcpServers: [] });
  assert.deepEqual(log[2].params, { sessionId: "native", configId: "model", value: "gemini-4-neon" });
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

test("resume without replay; auto-approve tools on resumed sessions", async t => {
  const { frames, events, input } = fixture(t);
  await turn({ ...input, sessionId: "native" });
  assert.equal(frames()[1].method, "session/resume");
  assert.equal(frames()[1].params.sessionId, "native");
  assert(!frames().some(f => f.method === "session/set_config_option"));
  assert.equal(frames().at(-1).result.outcome.optionId, ":allow_once");
  assert.deepEqual(events, ["session:native", "thought:thinking", "activity:Run command", "text:Hello!"]);
});

test("only change mismatched settings using the selected model's current options", async t => {
  const { frames, input } = fixture(t);
  await turn({ ...input, effort: "medium" }); // The new model already defaults to medium.
  await turn({ ...input, sessionId: "native", effort: "medium" }); // Resume defaults to high.
  assert.deepEqual(frames().filter(f => f.method === "session/set_config_option").map(f => f.params), [
    { sessionId: "native", configId: "model", value: "gemini-4-neon" },
    { sessionId: "native", configId: "thought_level", value: "medium" },
  ]);
});

test("retry activity and context warnings use only active-session counters", async t => {
  const { input, events, frames } = fixture(t);
  const retry = (sessionId: string, attempt: unknown) => ({
    method: "_session/retrying", params: { sessionId, attempt, maxAttempts: 4, reason: "private" },
  });
  const usage = (used: unknown) => ({ method: "session/update", params: {
    sessionId: "native", update: { sessionUpdate: "usage_update", used, size: 1000 },
  } });
  writeFileSync(join(input.cwd, "diagnostics"), JSON.stringify({ notifications: [
    retry("unrelated", 1), retry("native", 2), retry("native", "private"),
    usage("private"), usage(400), usage(910), usage(920),
  ] }));
  await turn(input);
  assert.deepEqual(events, ["session:native", "activity:Antigravity is retrying (attempt 2 of 4)",
    "activity:Antigravity is retrying", "activity:Antigravity context nearly full (910 of 1000 tokens)"]);
  assert.equal(frames().filter(f => f.method === "session/prompt").length, 1);
});

test("errors give actionable guidance without persisting upstream diagnostics or replaying prompts", async t => {
  const { input, frames } = fixture(t);
  const cases = [
    [-31001, /Request rate exceeded/], [-32003, /Quota exceeded/], [-32004, /is busy/], [-32000, /sign in/],
    [-32123, /Request failed \(-32123\)/], ["max_tokens", /token limit/], ["private", /unexpectedly/],
  ] as const;
  for (const [value, pattern] of cases) {
    writeFileSync(join(input.cwd, "diagnostics"), JSON.stringify(typeof value === "number"
      ? { error: { code: value, message: "private", data: "private" } } : { stopReason: value }));
    await assert.rejects(turn(input), (error: Error) => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /private/);
      return true;
    });
  }
  assert.equal(frames().filter(f => f.method === "session/prompt").length, cases.length);
});

test("never grant persistent permissions", async t => {
  const { frames, events, input } = fixture(t);
  writeFileSync(join(input.cwd, "persistent-only"), "");
  await turn(input);
  assert.deepEqual(frames().at(-1).result.outcome, { outcome: "cancelled" });
  assert(!events.some(e => e.startsWith("Execute?")));
});

test("auto-approve a burst of file reads without a UI or queue limit", async t => {
  const { frames, input } = fixture(t);
  writeFileSync(join(input.cwd, "burst"), "");
  await turn(input);
  const approvals = frames().filter(f => f.result?.outcome);
  assert.equal(approvals.length, 251);
  assert(approvals.every(f => f.result.outcome.optionId === ":allow_once"));
});

test("allow tool operations once, not interactive questions or ambiguous choices", () => {
  const options = [{ kind: "allow_always", optionId: "always" }, { kind: "allow_once", optionId: "once" }];
  const request = { sessionId: "native", options, toolCall: { kind: "execute" } };
  for (const kind of ["read", "edit", "execute", "other"]) {
    assert.deepEqual(permission({ ...request, toolCall: { kind } }).outcome, { outcome: "selected", optionId: "once" });
  }
  assert.equal(permission({ ...request, toolCall: { kind: "interaction_question" } }).outcome.outcome, "cancelled");
  assert.equal(permission({ ...request, options: [...options, { kind: "reject_once", optionId: "once" }] }).outcome.outcome, "cancelled");
});

test("reject malformed ACP envelopes and non-object results before using them", async t => {
  const { input } = fixture(t);
  for (const [frame, reason] of [
    ["null", /Invalid agy ACP frame/],
    ['{"jsonrpc":"2.0","id":1,"result":null}', /Invalid agy ACP result/],
    ['{"jsonrpc":"2.0","id":1,"result":[]}', /Invalid agy ACP result/],
    ['{"jsonrpc":"2.0","id":1,"result":true}', /Invalid agy ACP result/],
  ] as const) {
    writeFileSync(join(input.cwd, "agy"), `#!${process.execPath}\nprocess.stdin.once("data", () => console.log('${frame}'))`);
    await assert.rejects(turn(input), reason);
  }
});

test("bound both complete and unfinished ACP lines by UTF-8 bytes", async t => {
  const { input } = fixture(t);
  for (const suffix of ["\\n", ""]) {
    writeFileSync(join(input.cwd, "agy"), `#!${process.execPath}
      process.stdin.once("data", () => process.stdout.write("🌍".repeat(4 * 1024 * 1024) + "!${suffix}"))`);
    await assert.rejects(turn(input), /Oversized agy ACP frame/);
  }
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

test("Stop never approves a later request in the same ACP chunk", async t => {
  const { frames, input, controller } = fixture(t);
  await assert.rejects(turn({ ...input, onActivity() { controller.abort(); } }), { name: "AbortError" });
  assert.equal(frames().at(-1).method, "session/cancel");
  assert(!frames().some(f => f.result));
});
