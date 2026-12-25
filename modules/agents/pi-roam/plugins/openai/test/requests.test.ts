import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testHarness, TEST_MODEL_PROVIDER, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, loadProvider, normalizeContext, type Message } from "@earendil-works/pi-roam/v1/worker";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { type InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import { ASTRA, Mode } from "../plugin.ts";
import { ChatGPTRequest, defaults, direct, PersistentRequest } from "../requests.ts";
import { openAIAccount, observeOnce } from "../worker.ts";

const deadline = { type: "reasoning_deadline", id: "rd_1", reason: "activated", deadline: "2027-01-02T00:00:00Z" };
const reminder = { type: "current_time_reminder", id: "ctr_1", current_time: "2027-01-01T00:00:00Z" };
const clock = { type: "clock_call", id: "cc_1", call_id: "call_1" };
const result = { type: "clock_call_output", id: "cco_1", call_id: "call_1", output: reminder.current_time };
const reasoning = { type: "reasoning", id: "rs_1", encrypted_content: "opaque", summary: [] };
const call = { type: "function_call", id: "fc_1", call_id: "call_2", name: "check", arguments: "{}", status: "completed" };
const comment = { type: "message", role: "assistant", id: "msg_1", phase: "commentary", status: "completed",
  content: [{ type: "output_text", text: "Checking.", annotations: [] }] };

function completion(id: string, output: unknown[]) {
  const response = { id, status: "completed", output };
  const events = [{ type: "response.created", response },
    ...output.map((item, output_index) => ({ type: "response.output_item.done", item, output_index })),
    { type: "response.completed", response }];
  return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

test("Fast by capability, preserving existing overrides and JSON output", () => {
  const text = { format: { type: "json_schema" } };
  for (const model of [ASTRA, "gpt-6.2-sol", "gpt-5.4-mini", "gpt-6-astra"]) {
    assert.deepEqual(defaults(model, { model, text }), { model, service_tier: "priority", text: { ...text, verbosity: "low" } });
    assert.deepEqual(defaults(model, { model, text: { ...text, verbosity: undefined } })?.text, { ...text, verbosity: "low" });
    const explicit = { model, text: { ...text, verbosity: "high" }, service_tier: "flex" };
    assert.deepEqual(defaults(model, explicit), explicit);
  }
  assert.deepEqual(defaults("gpt-4o", { model: "gpt-4o" }), { model: "gpt-4o", service_tier: "priority" });
  assert.equal(defaults("gpt-5.5-pro", { model: "gpt-5.5-pro" }), undefined);
  assert.equal(defaults(ASTRA, { model: "other" }), undefined);
  assert.equal(direct({ api: "openai-responses", baseUrl: "https://api.openai.com/v1/custom" }), false);
  assert.equal(direct({ api: "openai-codex-responses", baseUrl: "https://api.openai.com/v1" }), false);
});

test("real pi-ai Responses encoder and SSE parser replay the hosted clock across a tool round", async () => {
  const provider = (await loadProvider("openai"))!;
  const model = provider.getModels().find(m => m.id === ASTRA)!;
  const messages: Message[] = [{ role: "user", content: "Check", timestamp: 0 }];
  const original = provider.streamSimple;
  const output = [deadline, reminder, reasoning, clock, result, comment, call];
  const request = new PersistentRequest(provider.id, messages, 1);
  const restore = observeOnce(provider, messages[0]!, request);
  const seen: unknown[] = [];
  const stream = provider.streamSimple(model, normalizeContext({ messages: [...messages] }), {
    apiKey: "sk-dummy", reasoning: "high", maxRetries: 0,
    onPayload(body) { return defaults(ASTRA, body); },
    onProviderStreamEvent(event) { seen.push(event); },
    async fetch(_url, init) {
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body.reasoning, { summary: "auto", experimental: { persistent: { deadline: "24h" } } });
      assert.deepEqual(body.tools, [{ type: "clock" }]);
      assert.equal(body.input.length, 1);
      assert.equal(body.store, false);
      assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
      return completion("resp_1", output);
    },
  });
  assert.equal(provider.streamSimple, original);
  restore();
  const answer = await stream.result();
  request.finish(answer);
  assert.equal(answer.stopReason, "toolUse", answer.errorMessage);
  assert.ok(seen.length >= output.length);
  assert.equal(answer.providerThinkingLevel, undefined);
  messages.push(JSON.parse(JSON.stringify(answer)), {
    role: "toolResult", toolName: "check", toolCallId: "call_2|fc_1", isError: false,
    content: [{ type: "text", text: "ok" }], timestamp: 0,
  });
  const next = new PersistentRequest(provider.id, messages, 1);
  let captured;
  await provider.streamSimple(model, normalizeContext({ messages }), {
    apiKey: "sk-dummy", reasoning: "max", maxRetries: 0,
    onPayload(body) { captured = next.payload(defaults(ASTRA, body)!); throw new Error("offline"); },
    async fetch() { throw new Error("unexpected fetch"); },
  }).result();
  assert.ok(captured);
  const body = JSON.parse(JSON.stringify(captured));
  assert.deepEqual(body.input.slice(1, -1), output);
  assert.equal(body.input.at(-1).type, "function_call_output");
  assert.equal(body.reasoning.effort, undefined);
  assert.equal(new PersistentRequest("another-account", messages, 1).history.length, 0);
  // A new turn still includes the previous calls and their anchors, but none
  // of the hosted clock items bound to the previous run.
  const input = [reasoning, comment, call];
  const turn = new PersistentRequest(provider.id, messages, 2);
  assert.deepEqual(turn.payload({ ...body, input }).input, input);
  assert.equal(turn.deadline, undefined);
  const legacy = { ...answer, openaiClock: { provider: provider.id, groups: request.groups, deadline } };
  const unknown = new PersistentRequest(provider.id, [legacy]);
  assert.equal(unknown.recover(legacy), false);
  assert.deepEqual(unknown.payload({ ...body, input }).input, input);
});

test("ChatGPT sign-in uses Codex effort and local time across tool calls without hosted clock items", async () => {
  const provider = (await loadProvider("openai"))!;
  const model = provider.getModels().find(m => m.id === ASTRA)!;
  const start = Date.now();
  const messages: Message[] = [{ role: "user", content: "Check", timestamp: start }];
  for (const round of [1, 2]) {
    const request = new ChatGPTRequest(start);
    observeOnce(provider, messages.at(-1)!, request);
    const answer = await provider.streamSimple(model, normalizeContext({ messages }), {
      apiKey: "dummy-oauth-token", reasoning: "high", maxRetries: 0,
      onPayload(body) { return defaults(ASTRA, body); },
      async fetch(_url, init) {
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body.reasoning, { summary: "auto", effort: "disabled" });
        assert.equal(body.service_tier, "priority");
        assert.equal(body.tools, undefined);
        assert.deepEqual(body.input.map((item: { type?: string; role?: string }) => item.role ?? item.type),
          round === 1 ? ["user", "developer"] : ["user", "function_call", "function_call_output", "developer"]);
        const prompt = body.input.at(-1).content;
        assert.ok(prompt.includes(new Date(start + 86400000).toISOString()));
        assert.match(prompt, /<current_time_reminder>/);
        const item = round === 1 ? call : { ...comment, phase: "final_answer" };
        return completion(`resp_${round}`, [item]);
      },
    }).result();
    request.finish(answer);
    assert.equal(answer.stopReason, round === 1 ? "toolUse" : "stop", answer.errorMessage);
    assert.ok(!("openaiClock" in answer));
    if (round === 1) messages.push(answer, { role: "toolResult", toolName: "check", toolCallId: "call_2|fc_1", isError: false,
      content: [{ type: "text", text: "ok" }], timestamp: Date.now() });
  }
});

test("ChatGPT cannot renew a turn by retrying or start tools past the cutoff", () => {
  const body = { model: ASTRA, input: [], store: false, stream: true, tools: [{ type: "function", name: "check" }] };
  const request = new ChatGPTRequest(0);
  assert.deepEqual(request.payload(body, 86399999).tools, body.tools);
  assert.throws(() => request.payload(body, 86400000), /24-hour deadline/);
  assert.throws(() => request.payload({ ...body, store: true }, 0), /stateless/);
  const message = fauxAssistantMessage([], { stopReason: "toolUse" });
  request.finish(message);
  assert.equal(message.stopReason, "error");
});

test("refuses incompatible requests and fails closed before tools if no deadline arrives", () => {
  const request = new PersistentRequest("openai", []);
  const body = { model: ASTRA, input: [], store: false, stream: true, tools: [{ type: "function" }, { type: "clock" }], include: ["other"] };
  assert.throws(() => request.payload(null));
  for (const conflict of [{ stream: false }, { stream: undefined }, { truncation: "auto" }, { store: true }, { conversation: "conv" }]) {
    assert.throws(() => request.payload({ ...body, ...conflict }));
  }
  const sent = request.payload(body);
  assert.deepEqual(sent.tools, body.tools);
  assert.deepEqual(sent.include, ["other", "reasoning.encrypted_content"]);
  const message = fauxAssistantMessage([], { stopReason: "toolUse" });
  request.finish(message);
  assert.equal(message.stopReason, "error");
});

test("worker loads, declines non-OpenAI chats, and restarts cleanly", async () => {
  const root = new URL("../", import.meta.url).pathname;
  const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins: [root] }, ctx);
    try {
      await h.host.root(async root => {
        const mode = await root.get(Mode, { session: h.session });
        assert.equal(mode.choice!.value, null);
      }, ctx);
      h.respond([fauxAssistantMessage([fauxText("ok")])]);
      await h.ask("hello", ctx);
      await h.restart(ctx);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});

test("no renewal on continuation, even after compaction, and no reuse in a different turn", () => {
  const request = new PersistentRequest("project", [], 72);
  const saved = { role: "assistant", openaiClock: { first: 72, provider: "project", groups: [], deadline } };
  assert.equal(new PersistentRequest("project", [], 73).recover(saved), false);
  assert.equal(new PersistentRequest("different", [], 72).recover(saved), false);
  assert.equal(request.recover(saved), true);
  const body = request.payload({ model: ASTRA, store: false, stream: true, input: [
    { role: "developer", content: "Context" },
    { type: "configuration_update", reasoning: { effort: "max" } },
    { type: "configuration_update", reasoning: { experimental: { persistent: { deadline: "24h" } } } },
    call,
  ] });
  assert.deepEqual(body.input, [{ role: "developer", content: "Context" }, deadline, call]);
  request.observe({ type: "response.completed", response: { id: "resp_2", output: [reminder, call] } });
  assert.equal(request.deadline, deadline);
});

test("one-shot observer excludes concurrent messages and unwinds on cancellation", async () => {
  const provider = (await loadProvider("openai"))!;
  const model = provider.getModels().find(m => m.id === ASTRA)!;
  const marker: Message = { role: "user", content: "test", timestamp: 0 };
  const original = provider.streamSimple;
  const request = new PersistentRequest(provider.id, []);
  const restore = observeOnce(provider, marker, request);
  let captured;
  await provider.streamSimple(model, normalizeContext({ messages: [{ ...marker }] }), {
    apiKey: "sk-dummy", maxRetries: 0, reasoning: "high",
    onPayload(body) { captured = body; throw new Error("offline"); },
    async fetch() { throw new Error("unexpected fetch"); },
  }).result();
  assert.ok(captured);
  assert.equal(request.connected, false);
  assert.notEqual(provider.streamSimple, original);
  restore();
  assert.equal(provider.streamSimple, original);
});

test("a cache refresh cannot feed the previous request, and a changed endpoint fails closed", async () => {
  const base = (await loadProvider("openai"))!;
  const model = base.getModels().find(m => m.id === ASTRA)!;
  const marker: Message = { role: "user", content: "Check", timestamp: 0 };
  const transcript = normalizeContext({ messages: [marker] });
  let warmed: Parameters<typeof base.streamSimple>[2];
  const provider: typeof base = {
    ...base,
    streamSimple(model, transcript, options) {
      warmed = { onProviderStreamEvent: options?.onProviderStreamEvent };
      return base.streamSimple(model, transcript, options);
    },
  };
  const original = provider.streamSimple;
  const request = new PersistentRequest(provider.id, [marker], 1);
  observeOnce(provider, marker, request);
  const result = await provider.streamSimple(model, transcript, {
    apiKey: "sk-dummy", maxRetries: 0,
    onPayload() { throw new Error("offline"); },
    async fetch() { throw new Error("unexpected fetch"); },
  }).result();
  assert.match(result.errorMessage!, /offline/);
  assert.ok(warmed?.onProviderStreamEvent);
  await warmed.onProviderStreamEvent({ type: "response.completed", response: { id: "warm", output: [deadline] } }, model);
  assert.equal(request.received, undefined);
  observeOnce(provider, marker, request);
  assert.throws(() => provider.streamSimple({ ...model, baseUrl: "https://proxy.invalid" }, transcript), /direct OpenAI/);
  assert.equal(provider.streamSimple, original);
});

test("account routing uses the held provider, not a model name or project-specific id", () => {
  const account = (thing: string, method: string, providerType: string, use = true) => ({
    thing, granted: new Set(use ? ["use"] : []), ref: { info: { value: { providerType, method } } },
  });
  const holding = [
    account("one", "api_key", "openai"), account("two", "api_key", "openai"),
    account("chatgpt", "oauth", "openai"), account("azure", "api_key", "azure"),
    account("denied", "api_key", "openai", false),
  ] as unknown as readonly InterfaceHeld<typeof ModelProvider>[];
  for (const id of ["one", "two"]) assert.equal(openAIAccount(holding, id), "api_key");
  assert.equal(openAIAccount(holding, "chatgpt"), "oauth");
  for (const id of ["azure", "denied", "unknown"]) assert.equal(openAIAccount(holding, id), undefined);
});
