import assert from "node:assert/strict";
import { it } from "node:test";
import { AssistantEntry, BACKGROUND_CONTEXT, ResetEntry } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import {
  type EntryId, type EntryRecord, type RunEndApi, fauxAssistantMessage, fauxProvider, fauxText, fauxThinking,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { history } from "../history.ts";
import { clean, excerpt, predict } from "../predict.ts";

const user: EntryRecord = {
  id: 1 as EntryId, conversationId: ROOT_CONVERSATION_ID, kind: INPUT_ENTRY,
  data: { author: { kind: "person", person: "A" }, chat: { messages: 1 }, mentions: [{ blocks: 1 }] },
  model: [{ role: "user", timestamp: 0, content: ["sender", "chat", "fix this", "file"].map(fauxText) }],
};
const answer = {
  id: 2, kind: AssistantEntry.kind, conversationId: ROOT_CONVERSATION_ID,
  model: [fauxAssistantMessage([fauxThinking("private"), fauxText("Done.")])],
} as unknown as EntryRecord;
const lines = [{ role: "user", text: "fix this" }, { role: "assistant", text: "Done." }] as const;
const model = fauxProvider({ models: [{ id: "chosen-model", reasoning: true }] }).getModel();

it("only forwards typed text and final answer, not tool rounds, thinking or expansions", () => {
  const tool = { ...answer, model: [fauxAssistantMessage("partial", { stopReason: "toolUse" })] } as unknown as EntryRecord;
  assert.deepEqual(excerpt([answer, tool, user], "A"), lines);
  assert.deepEqual(excerpt([answer, user], "B"), []);
  assert.deepEqual(excerpt([answer, { ...user, kind: ResetEntry.kind }, user], "A"), []);
  assert.deepEqual(excerpt([answer, { ...user, data: { author: { kind: "agent" } } }, user], "A"), []);
});

function scan(items: EntryRecord[]): Pick<RunEndApi, "entries"> {
  return { async entries(_query, limit, cursor) {
    const start = Number(cursor?.start ?? 0);
    const end = start + limit;
    return { items: items.slice(start, end), ...(end < items.length ? { next: { start: end } } : {}) };
  } };
}

it("keeps both ends of a long request and reply inside their original budgets", () => {
  const long = "start " + "x".repeat(2000) + " only on mobile";
  const request = { ...user, model: [{ role: "user", timestamp: 0, content: ["sender", "chat", long, "file"].map(fauxText) }] } as EntryRecord;
  const reply = { ...answer, model: [fauxAssistantMessage(long)] } as unknown as EntryRecord;
  const result = excerpt([reply, request], "A");
  assert.deepEqual(result.map(line => line.text.length), [800, 1800]);
  for (const line of result) assert.match(line.text, /^start x+ \[…] x+ only on mobile$/);
});

it("finds the user beyond 128 entries without forwarding agent updates or tool history", async () => {
  const final = { ...answer, id: 190 as EntryId };
  const tools = Array.from({ length: 187 }, (_, i) => ({
    ...answer, id: (188 - i) as EntryId, model: [fauxAssistantMessage("partial", { stopReason: "toolUse" })],
  } as unknown as EntryRecord));
  for (const kind of ["agent", "subagent", "conversation"]) {
    const report = { ...user, id: 189 as EntryId, data: { author: { kind } } };
    const api = scan([final, report, ...tools, user]);
    const entries = await history(api, user.id, final.id, new AbortController().signal, BACKGROUND_CONTEXT);
    assert.deepEqual(entries, [final, user]);
    assert.deepEqual(excerpt(entries, "A"), lines);
    // A standalone agent run cannot borrow the previous human's message.
    assert.deepEqual(await history(api, report.id, final.id, new AbortController().signal, BACKGROUND_CONTEXT), []);
  }
});

it("skips cancelled reads and forwards cancellation to an in-flight history scan", async () => {
  const stop = new AbortController();
  let reads = 0;
  const api: Pick<RunEndApi, "entries"> = { async entries(_query, _limit, _cursor, ctx) {
    reads++;
    stop.abort();
    assert.ok(ctx.abortSignal?.aborted);
    return { items: [answer, user] };
  } };
  const read = () => history(api, user.id, answer.id, stop.signal, BACKGROUND_CONTEXT);
  assert.deepEqual(await read(), []);
  assert.deepEqual(await read(), []);
  assert.equal(reads, 1);
});

it("stops at a reset, plugin input, cancellation or another person's message", async () => {
  const final = { ...answer, id: 3 as EntryId };
  const middle = { ...user, id: 2 as EntryId };
  const read = (entry: EntryRecord, signal = new AbortController().signal) =>
    history(scan([final, entry, user]), user.id, final.id, signal, BACKGROUND_CONTEXT);
  assert.deepEqual(await read({ ...middle, kind: ResetEntry.kind }), []);
  assert.deepEqual(await read({ ...middle, data: { author: { kind: "plugin" } } }), []);
  assert.deepEqual(await read(middle, AbortSignal.abort()), []);
  const other = await read({ ...middle, data: { author: { kind: "person", person: "B" } } });
  assert.deepEqual(excerpt(other, "A"), []);
});

it("requests low thinking on the exact supplied model in one separate, tool-free request", async () => {
  let count = 0;
  const signal = new AbortController().signal;
  const { text } = await predict({ model, thinking: "low", models: { async completeSimple(selected, context, options) {
    count++;
    assert.equal(selected, model);
    assert.equal(options?.signal, signal);
    assert.equal(options?.reasoning, "low");
    assert.equal(options.maxRetries, 0);
    assert.ok(options.maxTokens! >= 4096);
    assert.equal(context.tools, undefined);
    assert.equal(context.messages.length, 1);
    assert.equal(context.messages[0]?.content, JSON.stringify(lines));
    return fauxAssistantMessage([fauxThinking("private"), fauxText("run the tests")]);
  } } }, [...lines], signal);
  assert.equal(count, 1);
  assert.equal(text, "run the tests");
});

it("allows a concrete follow-up after completion but doesn't manufacture a fallback", async () => {
  const thread = [
    { role: "user" as const, text: "can you fix the sidebar on my phone?" },
    { role: "assistant" as const, text: "Fixed the sidebar. I only tested on desktop." },
  ];
  for (const [raw, expected] of [
    ["can you check it on mobile?", "can you check it on mobile?"], ["and mobile?", "and mobile?"], ["fix it", "fix it"],
    ["what’s next?", ""], ["thanks!", ""], ["yes", ""], ["NONE", ""], [thread[0]!.text, ""],
  ] as const) {
    let calls = 0;
    const result = await predict({ model, thinking: "off", models: { async completeSimple(_model, context) {
      calls++;
      assert.equal(context.messages[0]?.content, JSON.stringify(thread));
      return fauxAssistantMessage(raw);
    } } }, thread, new AbortController().signal);
    assert.deepEqual(result, { text: expected, outcome: expected ? "ready" : raw === "NONE" ? "none" : "filtered" });
    assert.equal(calls, 1);
  }
});

it("respects configured thinking and clamps unsupported effort", async () => {
  const calls: unknown[] = [];
  for (const requested of ["off", "medium", "high"] as const) {
    await predict({ model: { ...model, thinkingLevelMap: { high: null } }, thinking: requested, models: { async completeSimple(_model, _context, opts) {
      calls.push(opts?.reasoning);
      return fauxAssistantMessage("NONE");
    } } }, [...lines], new AbortController().signal);
  }
  assert.deepEqual(calls, [undefined, "medium", "medium"]);
});

it("uses the minimum mandatory level without changing models", async () => {
  const signal = new AbortController().signal;
  const calls: unknown[] = [];
  for (const selected of [
    { ...model, reasoning: false },
    { ...model, thinkingLevelMap: { low: null } },
    { ...model, thinkingLevelMap: { low: null, minimal: null, off: null } },
  ]) {
    await predict({ model: selected, thinking: "low", models: { async completeSimple(m, _context, opts) {
      assert.equal(m, selected);
      calls.push(opts?.reasoning);
      return fauxAssistantMessage("NONE");
    } } }, [...lines], signal);
  }
  assert.deepEqual(calls, [undefined, "medium", "medium"]);
});

it("drops a late reply even when the provider ignores cancellation", async () => {
  const ctl = new AbortController();
  const { text } = await predict({ model, thinking: "low", models: { async completeSimple() {
    ctl.abort();
    return fauxAssistantMessage("apply it");
  } } }, [...lines], ctl.signal);
  assert.equal(text, "");
});

it("declines empty, unsafe and malformed predictions", () => {
  for (const raw of ["", "none.", "NONE", "none because…", "User: do this", "/compact", "@someone", "a\nb",
    "<img>", "a\u202eb", "x".repeat(101), "https://example.com", "   "]) assert.equal(clean(raw), "");
  assert.equal(clean('  "test it"  '), "test it");
  assert.equal(clean("prueba otra vez"), "prueba otra vez");
});

it("trims a leading assistant after limiting the transcript", () => {
  assert.deepEqual(excerpt([answer, user, answer, answer, user], "A"), lines);
});

it("distinguishes provider failure from a decline and skips turn-bound models", async () => {
  const signal = new AbortController().signal;
  const models = { async completeSimple() { return fauxAssistantMessage("", { stopReason: "error" }); } };
  await assert.rejects(predict({ models, model, thinking: "low" }, [...lines], signal), /provider failed/);
  await assert.rejects(predict({ models, model: { ...model, api: "antigravity-acp" }, thinking: "low" }, [...lines], signal), /live chat/);
});
