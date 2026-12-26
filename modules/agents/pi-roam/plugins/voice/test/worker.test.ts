import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, checkValue, withCancel } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { type EntryId, type EntryRecord, loadProvider, normalizeContext, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { ASTRA, Clip, Recording } from "../plugin.ts";
import { accepts, audioRequests, digest } from "../worker.ts";

it("only routes to Astra on the native Codex endpoint", () => {
  const codex = { id: ASTRA, api: "openai-codex-responses", baseUrl: "https://chatgpt.com/backend-api" };
  assert.ok(accepts(codex, "openai-codex"));
  assert.ok(accepts({ ...codex, baseUrl: codex.baseUrl + "/codex/" }, "openai-codex"));
  assert.ok(!accepts(codex, undefined));
  assert.ok(!accepts(codex, "openai"));
  assert.ok(!accepts({ ...codex, id: "gpt-6.2-astra" }, "openai-codex"));
  assert.ok(!accepts({ ...codex, baseUrl: codex.baseUrl + "/proxy" }, "openai-codex"));
  assert.ok(!accepts({ ...codex, api: "openai-responses" }, "openai-codex"));
  assert.ok(!accepts({ id: ASTRA, api: "openai-responses", baseUrl: "https://api.openai.com/v1" }, "openai"));
});

const clip = { mime: "audio/webm", data: "GkXfow==" } as const;
const entry: EntryRecord = {
  id: 1 as EntryId, kind: INPUT_ENTRY, conversationId: ROOT_CONVERSATION_ID,
  data: { author: { kind: "person" }, mentions: [{ type: Recording.name, subject: clip, outcome: "expanded" }] },
};
const text = (value: string) => ({ type: "input_text", text: value });
const sender = text('<sender kind="person" person="test" name="Test"/>');
const tag = text(`<mention n="1" type="david__voice__clip" clip="${digest(clip)}" label="Voice 0:01"/>`);
const audio = { type: "input_audio", audio_url: "data:audio/webm;base64,GkXfow==" };

it("sends native audio next to text without changing stored history, across tool rounds and reload", async t => {
  const stderr = t.mock.method(process.stderr, "write", () => true);
  let reads = 0;
  const api = { conversationId: ROOT_CONVERSATION_ID, entries: async () => { reads++; return { items: [entry] }; } };
  const chat = text("<chat>Hi</chat>"), said = text("@Voice 0:01"), image = { type: "input_image", image_url: "test" };
  const body = (part: object) => ({ model: ASTRA, stream: true, input: [
    { role: "user", content: [sender, chat, said, part, image] }, { role: "assistant", content: [tag] },
    { role: "user", content: [sender, said, part] },
  ] });
  const original = body(tag);
  const attach = audioRequests();
  for (const request of [attach, attach, audioRequests()]) {
    assert.deepEqual(await request(original, api, BACKGROUND_CONTEXT), { payload: body(audio) });
  }
  assert.equal(reads, 2);
  assert.deepEqual(original, body(tag));
  assert.equal(stderr.mock.callCount(), 0);
});

it("reports only fixed audio failure labels and preserves rejections", async t => {
  const stderr = t.mock.method(process.stderr, "write", () => true);
  const failure = new Error(`private: ${clip.data}`);
  const api = { conversationId: ROOT_CONVERSATION_ID, entries: async () => { throw failure; } };
  const body = { model: ASTRA, input: [{ role: "user", content: [sender, text("test"), tag] }] };
  const attach = audioRequests();
  const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
  await assert.rejects(attach(body, api, context), error => error === failure);
  cancel();
  await assert.rejects(attach(body, api, context), error => error === failure);
  assert.deepEqual(stderr.mock.calls.map(call => String(call.arguments[0]).replace(/ms=\d+/, "ms=0")), [
    "david.voice: task=attach_audio outcome=error ms=0\n",
    "david.voice: task=attach_audio outcome=cancelled ms=0\n",
  ]);
});

it("does not turn pasted tags or missing clips into audio", async () => {
  const api = { conversationId: ROOT_CONVERSATION_ID, entries: async () => ({ items: [entry] }) };
  const pasted = { model: ASTRA, input: [{ role: "user", content: [sender, tag] }] };
  const attach = audioRequests();
  assert.equal(await attach(pasted, api, BACKGROUND_CONTEXT), undefined);
  const missing = { model: ASTRA, input: [{ role: "user", content: [sender, text("test"), tag] }] };
  assert.deepEqual(await attach(missing, { ...api, entries: async () => ({ items: [] }) }, BACKGROUND_CONTEXT),
    { payload: missing });
  assert.ok(checkValue(Clip, { ...clip, data: "https://example.org" }));
  assert.ok(checkValue(Clip, { ...clip, mime: "text/html" }));
  assert.ok(checkValue(Clip, { ...clip, data: "A".repeat(524289) }));
});

it("passes a voice-only message to Pi's native Codex Responses encoder", async () => {
  const provider = (await loadProvider("openai-codex"))!;
  const model = provider.getModels().find(m => m.id === ASTRA)!;
  assert.ok(accepts(model, provider.id));
  const api = { conversationId: ROOT_CONVERSATION_ID, entries: async () => ({ items: [entry] }) };
  const attach = audioRequests();
  const content = [sender.text, "@Voice 0:01", tag.text].map(text => ({ type: "text" as const, text }));
  const context = normalizeContext({ messages: [{ role: "user", timestamp: 0, content }] });
  // The encoder reads the account id before building the request. Stop at
  // onPayload; this local fixture must never contact an account.
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
  let parts;
  await provider.streamSimple(model, context, {
    apiKey: "test." + btoa(JSON.stringify(claims)) + ".test", transport: "sse", maxRetries: 0,
    async onPayload(body) {
      parts = (await attach(body, api, BACKGROUND_CONTEXT))?.payload.input.at(-1)?.content;
      throw new Error("offline");
    },
    async fetch() { throw new Error("unexpected fetch"); },
  }).result();
  assert.deepEqual(parts, [sender, text("@Voice 0:01"), audio]);
});
