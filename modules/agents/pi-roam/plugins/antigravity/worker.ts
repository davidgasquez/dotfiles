import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import {
  defineFacet, int, map, union, nul, method, obj, PersonId, type Static, str, withAbortSignal, BACKGROUND_CONTEXT,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
  conversationId, INPUT_ENTRY, inputAuthor, inputMentions, saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, defineExtension, type EntryRecord, GenerationTask, hook, LiveDoc, type Message,
} from "@earendil-works/pi-roam/v1/worker";
import {
  HarnessPlugins, HeldThings, SessionHarness, SessionSettings, thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { turn } from "./acp.ts";
import { agyPlugin, Answer, AntigravityModels, Approval, Question } from "./plugin.ts";
import { provider, type Dispatch } from "./stream.ts";
import { roamPrompt } from "./prompt.ts";
import { bridgeGate, roamTools, toolOverview } from "./tools.ts";

const Saved = agyPlugin.document("sessions", {
  version: 1, persist: true, checkpointWhen: () => true,
  schema: obj({ sessions: map(obj({ id: str(), cwd: str(), provider: str(), person: PersonId, last: int() })) }),
  initial: () => ({ sessions: {} }),
});
const Store = agyPlugin.local("store", {
  version: 1, params: {}, members: {
    question: Question, person: union([PersonId, nul()]), answer: method(Answer),
  },
});

// Use committed input metadata, not message prefixes that another agent could imitate.
export function submitted(entries: readonly EntryRecord[]) {
  const inputs = entries.filter(entry => entry.kind === INPUT_ENTRY);
  const author = inputAuthor(inputs[0]);
  if (author?.kind !== "person") throw new Error("Antigravity requires a personal message.");
  const text = inputs.map(entry => {
    const who = inputAuthor(entry);
    const message = entry.model?.[0];
    if (who?.kind !== "person" || who.person !== author.person || message?.role !== "user" ||
        typeof message.content === "string" || inputMentions(entry).length) {
      throw new Error("Send text only to Antigravity, without attachments or mentions.");
    }
    const [part, extra] = saidParts(message.content, entry);
    if (part?.type !== "text" || extra || !part.text.trim()) throw new Error("Expected a text message for Antigravity.");
    return part.text;
  }).join("\n\n");
  return { text, person: author.person, last: inputs.at(-1)!.id };
}

export default defineFacet((host, self) => {
  const tickets = new WeakMap<Message, Dispatch>();
  thingHarness(self, AntigravityModels);
  self.contribute(ModelProviderCode, [{ kind: AntigravityModels.name, load: async () => provider(tickets) }]);
  host.serve(Store, (_params, self) => {
    const settings = self.registry(SessionSettings);
    const harness = self.registry(SessionHarness);
    const held = self.registry(HeldThings);
    const saved = self.document(Saved);
    const question = self.writable<Static<typeof Question>>(null);
    const person = self.writable<PersonId | null>(null);
    let settle: ((allow: boolean) => void) | undefined;
    const lifetime = new AbortController();
    self.open(async () => lifetime, controller => controller.abort());

    self.contribute(HarnessPlugins, [defineExtension({
      name: agyPlugin.id("interactive"), hooks: [bridgeGate, hook(GenerationTask, {
        async beforeRequest({ messages }, api, ctx) {
          const now = settings.value;
          if (!now?.known || now.ended || conversationId(now.main) !== api.conversationId) return;
          const choice = now.conversations.get(now.main)?.model ?? now.model;
          if (!choice || api.models.getModel(choice.provider, choice.model)?.api !== "antigravity-acp") return;
          const run = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run;
          const last = messages.at(-1);
          if (!run?.first || run.turns || run.taskId !== api.taskId || !last) return;
          const page = await api.entries({ minEntryId: run.first, order: "ascending" }, 64, undefined, ctx);
          const session = harness.value;
          if (!session) return;
          const location = await session.location(now.main, ctx);
          const overview = toolOverview(await api.agent(ctx));
          const marker = { ...last };
          tickets.set(marker, async (output, model, effort) => {
            const canWork = () => location && [...held.value?.things.values() ?? []].some(group => group.some(item =>
              item.thing === location.machine && item.kind === ThisDevice.name && item.granted.has("work") &&
              item.ref.state.value.kind === "live" && item.ref.granted.has("work")));
            if (!location || !canWork()) {
              throw new Error("Antigravity needs a working folder on This device.");
            }
            if (page.next || model !== choice.model) throw new Error("Conversation changed. Please send again.");
            const { text, person: owner, last: entry } = submitted(page.items);
            const cwd = await realpath(location.folder);
            const prior = saved.value.sessions[now.main];
            if (prior && (prior.cwd !== cwd || prior.provider !== choice.provider || prior.person !== owner)) {
              throw new Error("Antigravity's working folder or account changed. Start a new conversation.");
            }
            if (prior && prior.last >= entry) throw new Error("Already sent to Antigravity. Send a new message to continue.");
            const controller = new AbortController();
            const signal = AbortSignal.any([controller.signal, lifetime.signal, output.signal]);
            try {
              const invoke = roamTools(session.durable, api, output.onActivity);
              await turn({ ...output, signal, model, effort, text, cwd, sessionId: prior?.id,
                systemPrompt: roamPrompt(messages, overview),
                async tools(...args) {
                  const current = settings.value;
                  if (!current?.known || current.ended || current.main !== now.main || !canWork()) {
                    throw new Error("Antigravity conversation unavailable");
                  }
                  return invoke(...args);
                },
                async onSession(id) {
                  // Checkpoint before sending: on interruption don't replay a command or edit.
                  await saved.change(draft => {
                    draft.sessions[now.main] = { id, cwd, person: owner, provider: choice.provider, last: entry };
                  }, withAbortSignal(signal, BACKGROUND_CONTEXT));
                },
                async permission({ title, detail }) {
                  if (settle || signal.aborted || title.length + detail.length > 64_000) return false;
                  const { promise, resolve } = Promise.withResolvers<boolean>();
                  const deny = () => resolve(false);
                  settle = resolve;
                  person.set(owner);
                  question.set({ id: randomUUID(), title, detail });
                  signal.addEventListener("abort", deny, { once: true });
                  const timer = setTimeout(deny, 300_000);
                  try { return await promise; } finally {
                    clearTimeout(timer);
                    signal.removeEventListener("abort", deny);
                    settle = undefined;
                    question.set(null);
                    person.set(null);
                  }
                },
              });
            } finally { controller.abort(); }
          });
          return { messages: [...messages.slice(0, -1), marker] };
        },
      })],
    })]);
    return { question: self.derive([question], ([q]) => q), person: self.derive([person], ([p]) => p), async answer({ id, allow }) {
      if (question.value?.id === id) settle?.(allow);
      return null;
    } };
  });
  host.serve(Approval, (_params, caller, _admitted, self) => {
    const store = self.get(Store, {});
    const mine = () => caller?.kind === "person" && caller.person === store.person.value;
    return {
      question: () => self.derive([store.question, store.person], ([request]) => mine() ? request : null),
      answer: async (value, ctx) => mine() ? store.answer(value, ctx) : null,
    };
  }, { admit: admitBySessionAccess(Approval) });
});
