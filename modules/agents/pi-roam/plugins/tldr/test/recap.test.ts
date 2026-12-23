import assert from "node:assert/strict";
import { it } from "node:test";
import { AssistantEntry, BACKGROUND_CONTEXT, ResetEntry } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import {
  type Conversation, type EntryId, type EntryRecord, fauxAssistantMessage, fauxProvider,
  fauxText, fauxThinking, fauxToolCall, ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { bullets, effort, excerpt, generate } from "../recap.ts";
import { lastRecap } from "../worker.ts";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { type Holding, interfaceSlot } from "@earendil-works/pi-roam/v1/worker/harness";
import { defaults, LUNA } from "../config.ts";
import { resolveChoice } from "../model.ts";

const user: EntryRecord = {
  id: 1 as EntryId, conversationId: ROOT_CONVERSATION_ID, kind: INPUT_ENTRY,
  data: { author: { kind: "person", person: "A" }, chat: { messages: 1 }, mentions: [{ blocks: 1 }] },
  model: [{ role: "user", timestamp: 0, content: ["sender", "chat", "Fix login", "file"].map(fauxText) }],
};
const answer = {
  id: 2, kind: AssistantEntry.kind, conversationId: ROOT_CONVERSATION_ID,
  model: [fauxAssistantMessage([fauxThinking("private"), fauxText("Fixed cookies.")])],
} as unknown as EntryRecord;

function scan(items: EntryRecord[]): Pick<Conversation, "entries"> {
  return { async entries(query, limit, cursor) {
    const rows = items.filter(e => e.id <= query.maxEntryId!);
    if (query.order === "descending") rows.reverse();
    const start = Number(cursor?.start ?? 0);
    const end = start + limit;
    return { items: rows.slice(start, end), ...(end < rows.length ? { next: { start: end } } : {}) };
  } };
}

it("uses only visible words through the requested snapshot and separates plans from answers", async () => {
  const progress = { ...answer, model: [fauxAssistantMessage([
    fauxThinking("private"), fauxText("Checking Safari"), fauxToolCall("read", { path: "secret" }),
  ], { stopReason: "toolUse" })] } as unknown as EntryRecord;
  const chat = scan([user, progress, { ...answer, id: 3 as EntryId, kind: "pi.tool-result" },
    { ...user, id: 4 as EntryId, kind: ResetEntry.kind },
    { ...user, id: 5 as EntryId, data: { author: { kind: "plugin" } } },
    { ...answer, id: 6 as EntryId }, { ...user, id: 7 as EntryId }]);
  assert.deepEqual(await excerpt(chat, 6 as EntryId, BACKGROUND_CONTEXT), { partial: false, lines: [
    { role: "user", text: "Fix login" }, { role: "progress", text: "Checking Safari" },
    { role: "assistant", text: "Fixed cookies." },
  ] });
  assert.deepEqual((await excerpt(scan([]), 1 as EntryId, BACKGROUND_CONTEXT)).lines, []);
});

it("retains the original goal and latest outcome across a very long history", async () => {
  const history = Array.from({ length: 300 }, (_, i) => ({ ...answer, kind: "pi.tool-result", id: (i+2) as EntryId }));
  const long = { ...answer, id: 302, model: [fauxAssistantMessage("Start" + "x".repeat(40000) + "End")] } as unknown as EntryRecord;
  const data = await excerpt(scan([user, ...history, long, { ...answer, id: 303 as EntryId }]), 303 as EntryId, BACKGROUND_CONTEXT);
  assert.ok(data.partial);
  assert.equal(data.lines[0]?.text, "Fix login");
  assert.match(data.lines[1]!.text, /^Start.*End$/);
  assert.ok(data.lines[1]!.text.length < 1900);
  assert.equal(data.lines.at(-1)?.text, "Fixed cookies.");
});

it("uses a separate tool-free request, never returning reasoning or incomplete output", async () => {
  const data = await excerpt(scan([user, answer]), answer.id, BACKGROUND_CONTEXT);
  const model = fauxProvider().getModel();
  const signal = new AbortController().signal;
  const reply = await generate({ async completeSimple(selected, context, opts) {
    assert.equal(selected, model);
    assert.equal(opts?.signal, signal);
    assert.equal(opts.maxRetries, 0);
    assert.equal(context.tools, undefined);
    assert.equal(context.messages.length, 1);
    assert.equal(context.messages[0]?.content, JSON.stringify(data));
    return fauxAssistantMessage([fauxThinking("private"), fauxText("Fixed cookies.\n Awaiting tests.")]);
  } }, model, data, signal);
  assert.equal(reply, "Fixed cookies.\nAwaiting tests.");
  for (const bad of [fauxAssistantMessage("x".repeat(801)), fauxAssistantMessage("Partial", { stopReason: "length" })])
    assert.equal(await generate({ async completeSimple() { return bad; } }, model, data, signal), undefined);
});

it("deduplicates concurrent and repeated opens, invalidates on change, and lets failures retry", async () => {
  const cached = lastRecap();
  let calls = 0;
  const run = async () => ({ kind: "ready", text: String(++calls), partial: false } as const);
  await Promise.all([cached("first", run), cached("first", run)]);
  await cached("first", run);
  assert.equal(calls, 1);
  await cached("next", run);
  assert.equal(calls, 2);
  assert.equal((await cached("new model", async () => { throw new Error(); })).kind, "failed");
  assert.equal((await cached("new model", run)).kind, "ready");
  assert.equal(calls, 3);
});

it("selects GPT-6 Luna with thinking off by default and never guesses between accounts", () => {
  const holding = (...ids: string[]) => ({
    things: new Map([[interfaceSlot(ModelProvider.name, "providers"), ids.map(thing => ({
      thing, granted: new Set(["use"]), ref: { info: { value: { providerType: "openai" } } },
    }))]]),
  }) as unknown as Holding;
  assert.equal(defaults.automatic, true);
  assert.equal(LUNA, "gpt-6-luna");
  assert.deepEqual(resolveChoice(defaults, null, holding("A")), { provider: "A", model: LUNA, thinking: "off" });
  assert.equal(resolveChoice(defaults, null, holding("A", "B")), undefined);
  assert.equal(resolveChoice(defaults, null, holding()), undefined);
});

it("keeps bullets separate, strips list markers and rejects oversized lists", () => {
  assert.equal(bullets("- Login works.\n\n • Pi fixed the cookie.\r\n3. Test on mobile."),
    "Login works.\nPi fixed the cookie.\nTest on mobile.");
  assert.equal(bullets("- \n"), undefined);
  assert.equal(bullets("- One\n- Two\n- Three\n- Four\n- Five"), undefined);
});

it("sends the chosen thinking level and never rounds up from off", async () => {
  const model = fauxProvider({ models: [{ id: "tester", reasoning: true }] }).getModel();
  assert.equal(effort({ ...model, thinkingLevelMap: { off: null } }, "off"), undefined);
  for (const level of ["off", "medium"] as const) {
    assert.equal(effort(model, level), level);
    await generate({ async completeSimple(_model, _context, opts) {
      assert.equal(opts?.reasoning, level === "off" ? undefined : level);
      return fauxAssistantMessage("- Pi fixed login.");
    } }, model, { lines: [], partial: false }, new AbortController().signal, level);
  }
});
