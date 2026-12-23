import assert from "node:assert/strict";
import test from "node:test";
import { createModels, type Message } from "@earendil-works/pi-roam/v1/worker";
import { parseModels } from "../server.ts";
import { type Dispatch, provider } from "../stream.ts";

async function measure(dispatch: Dispatch, id = "gemini-4-neon") {
  const [model] = parseModels(`${id}-high\tAgent (High)`);
  const message: Message = { role: "user", content: "test", timestamp: 1 };
  const agent = createModels();
  agent.setProvider(provider(new WeakMap([[message, dispatch]])));
  const reply = await agent.streamSimple(model!, { messages: [message] }).result();
  assert.equal(reply.stopReason, "stop");
  return reply.usage;
}

test("Neon prices the whole turn once, while the context meter uses the last step", async () => {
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
  assert(Math.abs(usage.cost.total - 0.01730895) < 1e-12);
  assert.equal(usage.cost.totalFromProvider, false);
});

test("counters from just the final reply work, including cache writes; unpriced models keep tokens", async () => {
  const send: Dispatch = async ({ onUsage }) => onUsage({ inputTokens: 1000, cachedReadTokens: 3000,
    cachedWriteTokens: 2000, outputTokens: 500 });
  const usage = await measure(send, "claude-sonnet-5-5");
  assert.equal(usage.totalTokens, 6500);
  assert.equal(usage.cost.cacheWrite, 0.005);
  assert(Math.abs(usage.cost.total - 0.0123) < 1e-12);
  const unknown = await measure(send, "unpriced");
  assert.equal(unknown.totalTokens, 6500);
  assert.equal(unknown.cost.total, 0);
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
  assert(Math.abs(usage.cost.total - 0.0045) < 1e-12);
});
