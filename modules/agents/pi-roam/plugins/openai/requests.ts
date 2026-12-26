import type { Provider } from "@earendil-works/pi-roam/v1";
import type { AssistantMessage, Message } from "@earendil-works/pi-roam/v1/worker";
import { ASTRA } from "./plugin.ts";

// Only Codex models with Fast pricing. Don't guess for new models: a tier
// unsupported by the model can reject the whole request.
const fast = new Set([
  "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna",
  "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.2-astra", ASTRA,
]);

type Item = Record<string, unknown>;
function record(value: unknown): value is Item {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function direct(model: { api: string; baseUrl: string }) {
  return model.api === "openai-codex-responses" && /^https:\/\/chatgpt\.com\/backend-api(\/codex)?\/?$/.test(model.baseUrl);
}

export function priority(model: { id: string; samplingParams?: Item }, body: unknown) {
  if (!record(body) || body.model !== model.id || !fast.has(model.id) || body.service_tier !== undefined) return;
  // Codex already defaults to low verbosity but doesn't copy model samplingParams.
  return { ...body, service_tier: model.samplingParams?.service_tier ?? "priority" };
}

// Codex pins an initial effort and replays changes as configuration_update
// items. None may override Persistent's request-level "disabled" effort.
function withoutEffort(item: Item): Item[] {
  if (item.type !== "configuration_update" || !record(item.reasoning)) return [item];
  const { reasoning, ...update } = item;
  const { effort, ...rest } = reasoning;
  if (Object.keys(rest).length) update.reasoning = rest;
  return Object.keys(update).length > 1 ? [update] : [];
}

export class Persistent {
  readonly expiresAt: number;
  connected = false;

  constructor(startedAt: number) {
    this.expiresAt = startedAt + 24 * 60 * 60 * 1000;
  }

  payload(body: unknown, now = Date.now()) {
    if (!record(body) || body.model !== ASTRA || !Array.isArray(body.input) || body.store !== false ||
        body.stream !== true || body.conversation != null || body.previous_response_id != null ||
        body.truncation != null || body.background === true) {
      throw new Error("Persistent Astra needs a stateless, streaming Codex request without truncation.");
    }
    if (now >= this.expiresAt) throw new Error("Persistent Astra reached its 24-hour deadline. Start a new turn.");
    const reasoning = record(body.reasoning) ? body.reasoning : {};
    const reminder = {
      role: "developer",
      content: `Persistent mode for this turn. Work through obstacles, test assumptions and verify the requested result. ` +
        `Keep going while there is meaningful work within scope. Finish when done, or by ${new Date(this.expiresAt).toISOString()} at the latest. ` +
        `Respect any earlier user deadline.\n<current_time_reminder>It is ${new Date(now).toISOString()}.</current_time_reminder>`,
    };
    // Request-only: don't accumulate reminders in history or carry them into fixed-effort turns.
    return { ...body, input: [...body.input.flatMap(withoutEffort), reminder], reasoning: { ...reasoning, effort: "disabled" } };
  }

  // Durable's payload hook cannot set a deadline signal and skips hook errors.
  // Bind both to one stream by private message identity; restore before dispatch.
  attach(provider: Provider, marker: Message) {
    const original = provider.streamSimple;
    const restore = () => { if (provider.streamSimple === wrapped) provider.streamSimple = original; };
    const wrapped: Provider["streamSimple"] = (model, transcript, options) => {
      if (!transcript.messages.includes(marker)) return original.call(provider, model, transcript, options);
      restore();
      if (model.id !== ASTRA || !direct(model)) throw new Error("Persistent Astra requires direct OpenAI Codex.");
      const cutoff = AbortSignal.timeout(Math.max(0, this.expiresAt - Date.now()));
      return original.call(provider, model, transcript, {
        ...options, signal: options?.signal ? AbortSignal.any([options.signal, cutoff]) : cutoff,
        onPayload: async (payload, sent) => {
          if (sent.provider !== "openai-codex" || sent.id !== ASTRA || !direct(sent)) {
            throw new Error("Persistent Astra requires direct OpenAI Codex.");
          }
          this.connected = true;
          return this.payload(await options?.onPayload?.(payload, sent) ?? payload);
        },
      });
    };
    provider.streamSimple = wrapped;
    return restore;
  }

  finish(message: AssistantMessage) {
    // pi-ai recorded the picker's fixed effort, not what went on the wire.
    delete message.providerThinkingLevel;
    if (message.stopReason === "toolUse" && Date.now() >= this.expiresAt) {
      message.stopReason = "error";
      message.errorMessage = "Persistent Astra reached its 24-hour deadline. Stopped before running any tools.";
    }
  }
}
