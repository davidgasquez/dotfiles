import assert from "node:assert/strict";
import test from "node:test";
import { createModels, type Message } from "@earendil-works/pi-roam/v1/worker";
import { parseModels } from "../server.ts";
import { type Dispatch, provider } from "../stream.ts";

async function measure(dispatch: Dispatch) {
  const [model] = parseModels("gemini-4-neon-high\tAgent (High)");
  const message: Message = { role: "user", content: "test", timestamp: 1 };
  const agent = createModels();
  const tickets = new WeakMap<object, Dispatch>();
  agent.setProvider(provider(tickets));
  const reply = await agent.streamSimple(model!, { messages: [message] }, {
    onPayload(token) { tickets.set(token as object, dispatch); return token; },
  }).result();
  assert.equal(reply.stopReason, "stop");
  return reply.usage;
}

test("Neon counts the whole turn once, while the context meter uses the last step", async () => {
  const final = { inputTokens: 4324, outputTokens: 96, cachedReadTokens: 19313, cachedWriteTokens: 0,
    thoughtTokens: 58, totalTokens: 23733 };
  const usage = await measure(async ({ onUsage }) => {
    onUsage({ inputTokens: 2164, outputTokens: 80, cachedReadTokens: 9599 }, 11843);
    onUsage(final, 11890);
    onUsage(final);
  });
  assert.equal(usage.totalTokens, 11890);
  assert.equal(usage.input, 4324);
  assert.equal(usage.output, 96);
  assert.equal(usage.reasoning, 58);
  assert.equal(usage.cacheRead, 19313);
  assert.equal(usage.cost.total, 0);
});

test("counters from just the final reply work, including cache writes", async () => {
  const send: Dispatch = async ({ onUsage }) => onUsage({ inputTokens: 1000, cachedReadTokens: 3000,
    cachedWriteTokens: 2000, outputTokens: 500 });
  const usage = await measure(send);
  assert.equal(usage.totalTokens, 6500);
  assert.equal(usage.cacheWrite, 2000);
  assert.equal(usage.cost.total, 0);
});

test("context alone has no price; bad counters never poison the ledger or erase a valid snapshot", async () => {
  const empty = await measure(async ({ onUsage }) => onUsage(undefined, 48000));
  assert.equal(empty.totalTokens, 48000);
  assert.equal(empty.cost.total, 0);
  const usage = await measure(async ({ onUsage }) => {
    onUsage({ inputTokens: 1000, outputTokens: 100 }, 1100);
    onUsage({ inputTokens: -1, outputTokens: 10 }, NaN);
    onUsage({ inputTokens: 1, outputTokens: Infinity });
  });
  assert.equal(usage.totalTokens, 1100);
  assert.equal(usage.input, 1000);
});
