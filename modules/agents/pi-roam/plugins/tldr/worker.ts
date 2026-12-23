import {
  type Context, defineFacet, int, method, nul, obj, PersonId, union, until, withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, conversationId, inputAuthor, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, defineExtension, type EntryId, GenerationTask, hook, type RunEndApi, WorkerBusy, WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, HeldThings, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { Selection } from "./config.ts";
import { resolveChoice, selectedModel } from "./model.ts";
import { Ready, Result, Summary, tldr } from "./plugin.ts";
import { effort, excerpt, generate } from "./recap.ts";

// Keep one recap in the session worker's store so it survives a cold start.
const Request = obj({ person: PersonId, conversation: ConversationKey });
const Snapshot = union([obj({
  person: PersonId, conversation: ConversationKey, turn: int(), choice: ModelChoice, result: Ready,
}), nul()]);
const Saved = tldr.document("saved", {
  version: 1, persist: true, schema: obj({ latest: Snapshot }), initial: () => ({ latest: null }), checkpointWhen: () => true,
});
const Work = tldr.local("worker", {
  version: 1, params: {}, members: { latest: Snapshot, summarize: method(Request, Result) },
});

type Turn = { conversation: ConversationKey; answer: EntryId; first: EntryId; api: RunEndApi; stop: AbortController };

// One worker per session. Share concurrent reads across tabs, not errors.
export function lastRecap() {
  let cache: { key: string; result: Promise<Result> } | undefined;
  return async (key: string, run: () => Promise<Result>): Promise<Result> => {
    if (cache?.key === key) return cache.result;
    const result = run().catch((): Result => ({ kind: "failed" }));
    cache = { key, result };
    const value = await result;
    if (cache?.result === result && value.kind !== "ready") cache = undefined;
    return value;
  };
}

export default defineFacet(host => {
  host.serve(Work, (_params, self) => {
    const saved = self.document(Saved);
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    const held = self.registry(HeldThings);
    const providers = self.registry(ModelProviderCode);
    const runtime = self.registry(WorkerRuntime);
    const cached = lastRecap();
    const pending = self.writable<Turn | undefined>(undefined);
    const busy = self.writable(0);
    self.contribute(WorkerBusy, busy);
    let active: Turn | undefined;

    async function summarize(person: PersonId, conversation: ConversationKey, context: Context, auto?: Turn): Promise<Result> {
      const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(context.abortSignal ? [context.abortSignal] : []),
        ...(auto ? [auto.stop.signal] : [])]);
      const ctx = withAbortSignal(signal, context);
      try {
        const open = await until(harness, value => !!value, ctx);
        if (!open || open.closing) return { kind: "unavailable" };
        await open.ready(ctx);
        const config = await runtime.value.host.root(async root => (await root.get(Selection, { person })).config.value, ctx);
        if (auto && !config.automatic) return { kind: "changed" };
        function current() {
          const now = settings.value;
          if (now?.known && !now.ended && now.main === conversation)
            return resolveChoice(config, now.conversations.get(conversation)?.model ?? now.model, held.value);
        }
        const choice = current();
        if (!choice) return { kind: "unavailable" };
        const chat = await open.durable.conversation(conversationId(conversation), ctx);
        if (!chat) return { kind: "empty" };
        const turn = (await chat.entries({ order: "descending" }, 1, undefined, ctx)).items[0]?.id;
        if (!turn) return { kind: "empty" };
        const matches = (other?: ModelChoice) => other?.provider === choice.provider &&
          other.model === choice.model && other.thinking === choice.thinking;
        const valid = () => !signal.aborted && !open.closing && matches(current());
        if ((auto && turn !== auto.answer) || !valid()) return { kind: "changed" };
        const previous = saved.value.latest;
        if (previous?.person === person && previous.conversation === conversation && previous.turn === turn &&
            matches(previous.choice)) return previous.result;
        const key = JSON.stringify([person, conversation, turn, choice.provider, choice.model, choice.thinking]);
        return cached(key, async () => {
          const data = await excerpt(chat, turn, ctx);
          if (!data.lines.length) return { kind: "empty" };
          const target = await selectedModel(choice, runtime.value, held.value,
            kind => providers.value.get(kind)?.value, ctx, signal);
          if (!target) return { kind: "unavailable" };
          const thinking = effort(target.model, choice.thinking);
          if (!thinking) return { kind: "thinking" };
          if (!valid()) return { kind: "changed" };
          const text = await generate(target.models, target.model, data, signal, thinking);
          if (!text) return { kind: "failed" };
          if (!valid()) return { kind: "changed" };
          const result = { kind: "ready", text, partial: data.partial } as const;
          await saved.change(draft => {
            if (draft.latest?.conversation === conversation && draft.latest.turn > turn) return;
            draft.latest = { person, conversation, turn, choice, result };
          }, ctx);
          return result;
        });
      } catch {
        return { kind: "failed" };
      }
    }

    // Don't wait for reads or a second model call in the chat's run-end hook.
    self.contribute(HarnessPlugins, [defineExtension({
      name: tldr.id("replies"), hooks: [hook(GenerationTask, {
        beforeRequest(_request, api) {
          if (active && api.conversationId === conversationId(active.conversation)) active.stop.abort();
          return undefined;
        },
        onRunEnd(end, api) {
          const now = settings.value;
          if (!now?.known || now.ended || api.conversationId !== conversationId(now.main)) return;
          active?.stop.abort();
          if (end.kind !== "answered" || end.reason !== "answer" || end.cut) return;
          active = { conversation: now.main, answer: end.answer, first: end.first, api, stop: new AbortController() };
          pending.set(active);
        },
      })],
    })]);
    self.on(pending, async ({ value: turn }, ctx) => {
      if (!turn || turn.stop.signal.aborted) return;
      pending.set(undefined);
      busy.set(1);
      try {
        const first = await turn.api.entry(turn.first, ctx);
        const author = inputAuthor(first);
        if (author?.kind !== "person" || turn.stop.signal.aborted) return;
        await summarize(author.person, turn.conversation, ctx, turn);
      } catch {
        // A closing worker must not block chat. A person can retry from the info button.
      } finally {
        if (active === turn) active = undefined;
        busy.set(0);
      }
    });
    return {
      latest: self.derive([saved], ([data]) => data.latest),
      summarize: ({ person, conversation }, ctx) => summarize(person, conversation, ctx),
    };
  });

  host.serve(Summary, (_params, principal, _admitted, self) => {
    const worker = self.get(Work, {});
    const person = principal.kind === "person" ? principal.person : undefined;
    const latest = self.derive([worker.latest], ([item]) => item && item.person === person ?
      { conversation: item.conversation, turn: item.turn, result: item.result } : null);
    return {
      latest: () => latest,
      summarize: async ({ conversation }, ctx) => person ? worker.summarize({ person, conversation }, ctx) : { kind: "unavailable" },
    };
  }, { admit: admitBySessionAccess(Summary) });
});
