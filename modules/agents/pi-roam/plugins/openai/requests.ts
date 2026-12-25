import { ASTRA } from "./plugin.ts";
import type { AssistantMessage, Message } from "@earendil-works/pi-roam/v1/worker";

// OpenAI's Fast pricing table, including the separately listed healthcare models and Codex.
// Don't guess for new models: a tier unsupported by the model can reject the whole request.
const fast = new Set([
  "gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini", "gpt-5.1", "gpt-5.2", "gpt-5.3-codex",
  "gpt-5.4", "gpt-5.4-mini", "gpt-5.5", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna",
  "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol",
  "gpt-6.2-astra", "gpt-6.3-astra", "gpt-6-astra-healthcare", "gpt-6-luna-healthcare",
  "gpt-6.1-sol-healthcare", "gpt-6.1-terra-healthcare", "gpt-6.2-astra-healthcare",
  "gpt-6.2-sol-healthcare", "gpt-6.3-astra-healthcare",
]);

type Item = Record<string, unknown>;
function record(value: unknown): value is Item {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function direct(model: { api: string; baseUrl: string }) {
  return model.api === "openai-responses" && /^https:\/\/api\.openai\.com\/v1\/?$/.test(model.baseUrl);
}

export function defaults(id: string, body: unknown) {
  if (!record(body) || body.model !== id || !fast.has(id)) return;
  const result = { ...body };
  // Existing samplingParams, including an explicit standard/flex tier, win.
  if (body.service_tier === undefined) result.service_tier = "priority";
  if (!id.startsWith("gpt-4") && (body.text === undefined || record(body.text))) {
    result.text = { ...body.text, verbosity: body.text?.verbosity ?? "low" };
  }
  return result;
}

function checkPersistent(body: unknown): asserts body is Item & { input: Item[] } {
  if (!record(body) || body.model !== ASTRA || !Array.isArray(body.input) || body.store !== false ||
      body.stream !== true || body.conversation != null ||
      body.previous_response_id != null || body.truncation != null || body.background === true) {
    throw new Error("Persistent Astra needs a stateless, streaming OpenAI Responses request without truncation.");
  }
}

// ChatGPT rejects the hosted clock. Codex maps Persistent to the wire effort "disabled"
// (protocol/src/openai_models/reasoning_effort.rs) and supplies time in developer messages.
export class ChatGPTRequest {
  readonly expiresAt: number;
  connected = false;

  constructor(startedAt: number) {
    this.expiresAt = startedAt + 24 * 60 * 60 * 1000;
  }

  payload(body: unknown, now = Date.now()): Item {
    checkPersistent(body);
    if (now >= this.expiresAt) throw new Error("Persistent Astra reached its 24-hour deadline. Start a new turn.");
    const reasoning = record(body.reasoning) ? body.reasoning : {};
    const reminder = {
      role: "developer",
      content: `Persistent mode for this turn. Work through obstacles, test assumptions and verify the requested result. ` +
        `Keep going while there is meaningful work within scope. Finish when done, or by ${new Date(this.expiresAt).toISOString()} at the latest. ` +
        `Respect any earlier user deadline.\n<current_time_reminder>It is ${new Date(now).toISOString()}.</current_time_reminder>`,
    };
    // Request-only: don't accumulate reminders in history or carry them into fixed-effort turns.
    return { ...body, input: [...body.input, reminder], reasoning: { ...reasoning, effort: "disabled" } };
  }

  finish(message: AssistantMessage) {
    if (message.stopReason === "toolUse" && Date.now() >= this.expiresAt) {
      message.stopReason = "error";
      message.errorMessage = "Persistent Astra reached its 24-hour deadline. Stopped before running any tools.";
    }
  }
}

// pi-ai already replays reasoning signatures, assistant phases and tool calls. The four hosted
// timing items are not message blocks. Store only those items, alongside their original anchors.
const timing = new Set(["reasoning_deadline", "current_time_reminder", "clock_call", "clock_call_output"]);
type Group = { anchor: string; after: boolean; items: Item[] };
type Replay = { provider: string; groups: Group[]; deadline: Item; first?: number };
type Recorded = AssistantMessage & { openaiClock?: Replay };

function anchor(item: Item) {
  const id = item.call_id ?? item.id;
  return typeof id === "string" ? id : undefined;
}

function clockGroups(output: Item[]): Group[] {
  const groups: Group[] = [];
  let previous: string | undefined;
  let items: Item[] = [];
  for (const item of output) {
    if (timing.has(String(item.type))) items.push(item);
    else if (anchor(item)) {
      previous = anchor(item)!;
      if (items.length) groups.push({ anchor: previous, after: false, items });
      items = [];
    }
  }
  if (items.length && previous) groups.push({ anchor: previous, after: true, items });
  return groups;
}

export class PersistentRequest {
  readonly provider: string;
  readonly first?: number;
  readonly history: Replay[];
  groups: Group[] = [];
  received?: string;
  deadline?: Item;
  connected = false;

  constructor(provider: string, messages: readonly Message[], first?: number) {
    this.first = first;
    this.provider = provider;
    this.history = messages.flatMap(m => {
      const replay = m.role === "assistant" ? (m as Recorded).openaiClock : undefined;
      return this.first !== undefined && replay?.provider === provider && replay.first === this.first ? [replay] : [];
    });
    this.deadline = this.history.at(-1)?.deadline;
  }

  recover(message: unknown) {
    if (this.first === undefined || !record(message) || !record(message.openaiClock)) return false;
    const saved = message.openaiClock;
    if (saved.first !== this.first || saved.provider !== this.provider || !record(saved.deadline)) return false;
    this.deadline = saved.deadline;
    return true;
  }

  payload(body: unknown): Item {
    checkPersistent(body);
    const tools = Array.isArray(body.tools) ? [...body.tools] : [];
    if (!tools.some(t => t.type === "clock")) tools.push({ type: "clock" });
    const include = new Set(Array.isArray(body.include) ? body.include : []);
    include.add("reasoning.encrypted_content");
    const reasoning = record(body.reasoning) ? { ...body.reasoning } : {};
    delete reasoning.effort;
    reasoning.experimental = {
      ...(record(reasoning.experimental) ? reasoning.experimental : {}), persistent: { deadline: "24h" },
    };

    const before = new Map<string, Item[]>(), after = new Map<string, Item[]>();
    for (const replay of this.history) {
      for (const group of replay.groups) (group.after ? after : before).set(group.anchor, group.items);
    }
    // pi-ai 1.10+ also sends the selected effort as configuration_update items. Repeating
    // persistent in one of those would *renew* the deadline at every tool round.
    const input: Item[] = [];
    for (const item of body.input) {
      if (item.type === "configuration_update" && record(item.reasoning)) {
        const { effort, experimental, ...rest } = item.reasoning;
        if (record(experimental)) {
          const { persistent, ...others } = experimental;
          if (Object.keys(others).length) rest.experimental = others;
        }
        const { reasoning: _, ...update } = item;
        if (Object.keys(rest).length) update.reasoning = rest;
        if (Object.keys(update).length > 1) input.push(update);
        continue;
      }
      const key = anchor(item);
      if (key && before.has(key)) input.push(...before.get(key)!);
      input.push(item);
      if (key && after.has(key)) input.push(...after.get(key)!);
      // A call and its output share call_id.
      if (key) { before.delete(key); after.delete(key); }
    }
    // Compaction can drop the start of the turn while keeping later calls. Carry its exact
    // UTC cutoff forward, never compute a new one locally.
    if (this.deadline && !input.some(item => item.id === this.deadline!.id)) {
      const first = input.findIndex(item => item.role !== "system" && item.role !== "developer");
      input.splice(first < 0 ? input.length : first, 0, this.deadline);
    }
    return { ...body, input, tools, include: [...include], reasoning };
  }

  observe(event: unknown) {
    if (!record(event) || event.type !== "response.completed" || !record(event.response)) return;
    const { output, id } = event.response;
    if (typeof id !== "string" || !Array.isArray(output)) return;
    this.received = id;
    this.groups = clockGroups(output);
    this.deadline = output.findLast(item => item.type === "reasoning_deadline") ?? this.deadline;
  }

  finish(message: Recorded) {
    if (message.stopReason !== "toolUse" && message.stopReason !== "stop") return;
    if (!this.received || message.responseId !== this.received || !this.deadline) {
      message.stopReason = "error";
      message.errorMessage = "Persistent Astra returned no usable deadline. Stopped before running any tools.";
      return;
    }
    delete message.providerThinkingLevel;
    message.openaiClock = { provider: this.provider, groups: this.groups, deadline: this.deadline,
      ...(this.first === undefined ? {} : { first: this.first }) };
  }
}
