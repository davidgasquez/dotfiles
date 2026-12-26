import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { permission, turn } from "../acp.ts";
import { fakeAgy } from "./fixture.ts";

function fixture(t: TestContext) {
  const { dir: cwd, log: frames } = fakeAgy(t);
  const events: string[] = [];
  const controller = new AbortController();
  const input: Parameters<typeof turn>[0] = {
    cwd, model: "gemini-4-neon", effort: "high", text: "  Actual input\n🌍", signal: controller.signal,
    async onSession(id) {
      await delay(25);
      events.push(`session:${id}`);
      writeFileSync(join(cwd, "saved"), id);
    },
    approve: async () => true,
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

test("fail before opening a session when required ACP capabilities are missing", async t => {
  const { frames, input } = fixture(t);
  writeFileSync(join(input.cwd, "legacy-cli"), "");
  await assert.rejects(turn({ ...input, systemPrompt: "Only in ACP metadata" }), /Update agy/);
  assert.equal(frames().length, 1);
});

test("use Auto only when the CLI offers it", async t => {
  const { input, frames } = fixture(t);
  writeFileSync(join(input.cwd, "auto"), "");
  await turn(input);
  assert(frames().some(f => f.params?.configId === "mode" && f.params.value === "auto"));
});

test("resume without replay; ask for permission again", async t => {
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

test("emit only one fixed diagnostic per ACP turn, including failures and cancellations", async t => {
  const { input, controller } = fixture(t);
  const lines: string[] = [];
  t.mock.method(process.stderr, "write", (line: string) => { lines.push(line); return true; });
  await turn(input);
  await assert.rejects(turn({ ...input, model: "private" }), /Unsupported agy model/);
  writeFileSync(join(input.cwd, "diagnostics"), JSON.stringify({ stopReason: "cancelled" }));
  await assert.rejects(turn(input), /Antigravity cancelled the turn/);
  controller.abort();
  await assert.rejects(turn(input), { name: "AbortError" });
  assert.deepEqual(lines.map(line => line.replace(/ms=\d+\n$/, "ms=N\n")),
    ["success", "error", "cancelled", "cancelled"].map(outcome => `david.antigravity: task=acp_turn outcome=${outcome} ms=N\n`));
});

test("never grant persistent permissions", async t => {
  const { frames, events, input } = fixture(t);
  writeFileSync(join(input.cwd, "persistent-only"), "");
  await turn(input);
  assert.deepEqual(frames().at(-1).result.outcome, { outcome: "cancelled" });
  assert(!events.some(e => e.startsWith("Execute?")));
});

test("pass warnings through, refuse ambiguous grants and never approve questions", async () => {
  const allow = { kind: "allow_once", optionId: "once", _meta: { "agy.security.warning": { message: "Warning!" } } };
  const options = [allow, { kind: "reject_once", optionId: "no" }];
  const toolCall = { kind: "execute", toolCallId: "cmd", rawInput: { command: "echo hello" } };
  const request = { sessionId: "native", options, toolCall };
  const signal = new AbortController().signal;
  assert.deepEqual(await permission(request, async detail => {
    assert.match(detail, /Warning!.*echo hello/s);
    return false;
  }, signal), { outcome: "selected", optionId: "no" });
  assert.equal((await permission(request, async () => undefined, signal)).outcome, "cancelled");
  for (const malformed of [
    { toolCall: { ...toolCall, rawInput: {} } }, { toolCall: { ...toolCall, toolCallId: "interaction_123" } },
    { toolCall: { ...toolCall, kind: "interaction_question" } }, { options: [...options, allow] },
    { options: [...options, { ...allow, optionId: "another" }] }, { options: [allow] },
  ]) assert.equal((await permission({ ...request, ...malformed }, async () => assert.fail(), signal)).outcome, "cancelled");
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
  await assert.rejects(turn(input), /CLI not found/);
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

test("cancel a silent prompt, but don't count time waiting for permission", async t => {
  const { frames, input } = fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await turn({ ...input, async approve() {
    await Promise.resolve(); // The approval is now tracked.
    t.mock.timers.tick(900_001);
    return false;
  } });
  await assert.rejects(turn({ ...input, onActivity() { t.mock.timers.tick(900_001); } }), /prompt timed out/);
  assert.equal(frames().at(-1).method, "session/cancel");
});
