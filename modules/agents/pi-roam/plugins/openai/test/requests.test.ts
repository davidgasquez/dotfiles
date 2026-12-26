import assert from "node:assert/strict";
import { test } from "node:test";
import { zstdDecompressSync } from "node:zlib";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testHarness, TEST_MODEL_PROVIDER, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, loadProvider, normalizeContext, type Message } from "@earendil-works/pi-roam/v1/worker";
import { ASTRA, Mode } from "../plugin.ts";
import { direct, Persistent, priority } from "../requests.ts";

const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
const offline = {
  apiKey: "test." + btoa(JSON.stringify(claims)) + ".test", transport: "sse", maxRetries: 0,
  async fetch() { throw new Error("offline"); },
} as const;

async function codex() {
  const provider = (await loadProvider("openai-codex"))!;
  return { provider, model: provider.getModels().find(m => m.id === ASTRA)! };
}

test("Fast is limited to direct Codex models and preserves overrides and fixed efforts", async () => {
  const { model } = await codex();
  assert.ok(direct(model));
  assert.ok(!direct({ ...model, baseUrl: model.baseUrl + "/proxy" }));
  assert.ok(!direct({ ...model, api: "openai-responses" }));
  assert.ok(!direct({ ...model, baseUrl: "https://api.openai.com/v1" }));
  for (const id of [ASTRA, "gpt-6.2-sol", "gpt-6-astra"]) {
    const body = { model: id, text: { verbosity: "high" }, reasoning: { effort: "max" } };
    assert.deepEqual(priority({ id }, body), { ...body, service_tier: "priority" });
    assert.equal(priority({ id, samplingParams: { service_tier: "default" } }, body)?.service_tier, "default");
    assert.equal(priority({ id }, { ...body, service_tier: "flex" }), undefined);
  }
  assert.equal(priority({ id: "unknown" }, { model: "unknown" }), undefined);
  assert.equal(priority(model, { model: "other" }), undefined);
});

test("Fast payloads get native Codex tier pricing once, with explicit response tiers taking precedence", async () => {
  const { provider, model } = await codex();
  const transcript = normalizeContext({ messages: [{ role: "user", content: "Check", timestamp: 0 }] });
  const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 },
    output_tokens: 30, total_tokens: 130 };
  async function cost(request: string | undefined, reported?: string, native = false) {
    const response = { status: "completed", output: [], usage, service_tier: reported };
    const options = {
      ...offline,
      async fetch() { return new Response(`data: ${JSON.stringify({ type: "response.completed", response })}\n\n`); },
    };
    // stream accepts serviceTier. Roam uses streamSimple, where the plugin sets only the payload.
    const explicit = { ...options, serviceTier: request };
    const result = await (native ? provider.stream(model, transcript, explicit) : provider.streamSimple(model, transcript, {
      ...options, onPayload: body => priority({ ...model, samplingParams: { service_tier: request } }, body),
    })).result();
    assert.equal(result.stopReason, "stop", result.errorMessage);
    return result.usage.cost;
  }
  const standard = await cost("default", undefined, true);
  const fast = await cost("priority", undefined, true);
  const flex = await cost("flex", undefined, true);
  assert.ok(fast.total > standard.total && standard.total > flex.total && flex.total > 0);
  for (const reported of [undefined, "default", "priority"]) assert.deepEqual(await cost(undefined, reported), fast);
  assert.deepEqual(await cost(undefined, "flex"), flex);
  assert.deepEqual(await cost(undefined, "auto"), standard);
  assert.deepEqual(await cost("default"), standard);
  assert.deepEqual(await cost("flex", "default"), flex);
  assert.deepEqual(await cost("flex", "priority"), fast);
});

test("Persistent overrides Codex's initial effort and later updates, without changing history", async () => {
  const { provider, model } = await codex();
  const start = Date.now();
  const user: Message = { role: "user", content: "Check", timestamp: start };
  const previous = { ...fauxAssistantMessage("Done"), api: model.api, provider: model.provider,
    model: model.id, providerThinkingLevel: "low" };
  const transcript = normalizeContext({ messages: [previous, user] });
  const request = new Persistent(start);
  const original = provider.streamSimple;
  request.attach(provider, user);
  let captured, wire;
  const result = await provider.streamSimple(model, transcript, {
    ...offline, reasoning: "max",
    onPayload(body) { captured = body; return priority(model, body); },
    async fetch(_url, init) {
      wire = typeof init?.body === "string" ? init.body : zstdDecompressSync(init?.body as Uint8Array).toString();
      throw new Error("offline");
    },
  }).result();
  assert.equal(provider.streamSimple, original);
  assert.match(result.errorMessage!, /offline/);
  assert.equal(request.connected, true);
  const body = JSON.parse(JSON.stringify(captured));
  assert.ok(wire);
  const sent = JSON.parse(wire);
  assert.equal(sent.service_tier, "priority");
  assert.equal(body.reasoning.effort, "low");
  assert.deepEqual(body.input.at(-1), { type: "configuration_update", reasoning: { effort: "max" } });
  assert.deepEqual(sent.reasoning, { summary: "auto", effort: "disabled" });
  assert.deepEqual(sent.input.slice(0, -1), body.input.slice(0, -1));
  const reminder = sent.input.at(-1);
  assert.ok(reminder?.role === "developer" && typeof reminder.content === "string");
  assert.ok(reminder.content.includes(new Date(start + 86400000).toISOString()));
  assert.match(reminder.content, /<current_time_reminder>/);
  request.finish(result);
  assert.equal(result.providerThinkingLevel, undefined);
});

test("retrying cannot renew a deadline, start tools past it or enable a stateful request", () => {
  const request = new Persistent(0);
  const body = { model: ASTRA, input: [{ type: "configuration_update", reasoning: { effort: "high", summary: "auto" } }],
    store: false, stream: true };
  assert.deepEqual(request.payload(body, 86399999).input[0], { type: "configuration_update", reasoning: { summary: "auto" } });
  assert.throws(() => request.payload(body, 86400000), /24-hour deadline/);
  for (const conflict of [{ stream: false }, { truncation: "auto" }, { store: true }, { previous_response_id: "resp" }]) {
    assert.throws(() => request.payload({ ...body, ...conflict }, 0), /stateless/);
  }
  const message = fauxAssistantMessage([], { stopReason: "toolUse" });
  request.finish(message);
  assert.equal(message.stopReason, "error");
});

test("the deadline binds one request, respects cancellation and rejects a changed endpoint", async () => {
  const { provider, model } = await codex();
  const marker: Message = { role: "user", content: "Check", timestamp: Date.now() };
  const request = new Persistent(marker.timestamp);
  const original = provider.streamSimple;
  const restore = request.attach(provider, marker);
  await provider.streamSimple(model, normalizeContext({ messages: [{ ...marker }] }), offline).result();
  assert.equal(request.connected, false);
  assert.notEqual(provider.streamSimple, original);
  restore();
  assert.equal(provider.streamSimple, original);
  const transcript = normalizeContext({ messages: [marker] });
  request.attach(provider, marker);
  assert.throws(() => provider.streamSimple({ ...model, baseUrl: "https://proxy.invalid" }, transcript, offline), /direct OpenAI/);
  assert.equal(provider.streamSimple, original);
  request.attach(provider, marker);
  const controller = new AbortController();
  let aborted;
  await provider.streamSimple(model, transcript, {
    ...offline, signal: controller.signal,
    async fetch(_url, init) {
      controller.abort();
      aborted = init?.signal?.aborted;
      throw new Error("offline");
    },
  }).result();
  assert.equal(aborted, true);
});

test("worker loads, declines non-Codex chats, and restarts cleanly", async () => {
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
