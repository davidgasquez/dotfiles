import {
  type Api, type AssistantMessage, calculateCost, clampThinkingLevel, createAssistantMessageEventStream, createProvider,
  type Message, type Model, type SimpleStreamOptions, type TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import type { turn } from "./acp.ts";

type Input = Parameters<typeof turn>[0];
type Output = Pick<Input, "onText" | "onThought" | "onActivity" | "onUsage" | "signal">;
export type Dispatch = (output: Output, model: string, effort?: string) => Promise<void>;

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Both usage_update and the final reply can carry the same snapshot. Replace, never add.
// agy excludes cache hits from input and includes thinking in output. Pi also uses totalTokens
// for context/compaction: use the last context size there, not the sum of repeated prompts.
function trackUsage(model: Model<Api>, usage: AssistantMessage["usage"]): Input["onUsage"] {
  let contextUsed = 0;
  return (snapshot, used) => {
    if (count(used) && used > 0) usage.totalTokens = contextUsed = used;
    if (!snapshot) return;
    const { inputTokens: input, outputTokens: output, cachedReadTokens: cacheRead = 0,
      cachedWriteTokens: cacheWrite = 0, thoughtTokens } = snapshot;
    if (![input, output, cacheRead, cacheWrite].every(count)) return;
    const sum = input + output + cacheRead + cacheWrite;
    if (!count(sum) || !sum) return;
    Object.assign(usage, { input, output, cacheRead, cacheWrite, totalTokens: contextUsed || sum });
    if (count(thoughtTokens) && thoughtTokens <= output) usage.reasoning = thoughtTokens;
    else delete usage.reasoning;
    calculateCost(model, usage);
  };
}

// A fresh marker object binds one authorized interactive send to one stream. Other
// consumers (titles, cache warming, compaction, etc.) cannot start an agy turn.
export function provider(tickets: WeakMap<Message, Dispatch>) {
  function stream(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) {
    const events = createAssistantMessageEventStream();
    const signal = options?.signal ?? new AbortController().signal;
    const reply: AssistantMessage = {
      role: "assistant", provider: model.provider, model: model.id, api: model.api,
      timestamp: Date.now(), content: [], stopReason: "stop",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    let index = -1;
    function endBlock() {
      const block = reply.content[index];
      if (block?.type === "text") events.push({ type: "text_end", contentIndex: index, content: block.text, partial: reply });
      if (block?.type === "thinking") events.push({ type: "thinking_end", contentIndex: index, content: block.thinking, partial: reply });
      index = -1;
    }
    function append(kind: "text" | "thinking", delta: string) {
      if (!delta || signal.aborted) return;
      if (kind !== reply.content[index]?.type) {
        endBlock();
        index = reply.content.length;
        reply.content.push(kind === "text" ? { type: kind, text: "" } : { type: kind, thinking: "" });
        events.push({ type: `${kind}_start`, contentIndex: index, partial: reply });
      }
      const block = reply.content[index];
      if (block?.type === "thinking") block.thinking += delta;
      if (block?.type === "text") block.text += delta;
      events.push({ type: `${kind}_delta`, contentIndex: index, delta, partial: reply });
    }
    void (async () => {
      try {
        const last = context.messages.at(-1);
        const dispatch = last && tickets.get(last);
        if (!last || !dispatch) throw new Error("Antigravity requires a local Pi conversation or a registered subagent task.");
        tickets.delete(last);
        signal.throwIfAborted();
        events.push({ type: "start", partial: reply });
        let activity = "";
        await dispatch({
          signal,
          onText: text => append("text", text),
          onThought: text => append("thinking", text),
          onUsage: trackUsage(model, reply.usage),
          // ACP tool activity has already happened. Never return an executable Pi tool call.
          onActivity: label => {
            if (label && label !== activity) append("thinking", `\n${label}\n`);
            activity = label;
          },
        }, model.id, model.reasoning ? clampThinkingLevel(model, options?.reasoning ?? "off") : undefined);
        signal.throwIfAborted();
        endBlock();
        events.push({ type: "done", reason: "stop", message: reply });
      } catch (error) {
        endBlock();
        const stopped = signal.aborted || (error instanceof Error && error.name === "AbortError");
        reply.stopReason = stopped ? "aborted" : "error";
        reply.errorMessage = stopped ? "Stopped" : error instanceof Error ? error.message : "Antigravity failed";
        events.push({ type: "error", reason: reply.stopReason, error: reply });
      } finally { events.end(reply); }
    })();
    return events;
  }
  return createProvider({
    id: "antigravity", name: "Antigravity", models: [],
    auth: { apiKey: { name: "Antigravity", resolve: async () => ({ auth: {} }) } },
    api: { "antigravity-acp": { stream, streamSimple: stream } },
  });
}
