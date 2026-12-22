import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, contribute, defineFacet, type PersonId, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, inputAuthor, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, defineExtension, type EntryId, GenerationTask, hook,
  LiveDoc, type RunEndApi, WorkerBusy, WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, HeldThings, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { selectedModel } from "./selected-model.ts";
import { Latest } from "./cache.ts";
import { history } from "./history.ts";
import { Selection } from "./config.ts";
import { next, type Offer, Prediction } from "./plugin.ts";
import { excerpt, predict } from "./predict.ts";

type Active = {
  main: ConversationKey;
  answer: number;
  choice: ModelChoice;
  stop: AbortController;
  person?: PersonId;
};
type Turn = Active & { first: EntryId; answer: EntryId; api: RunEndApi };

const idle: Offer = { turn: 0, state: "idle", text: "" };

export default defineFacet(host => {
  // One worker per session. A page is an observer, never the owner of the request.
  const listeners = new Set<() => void>();
  let current: Active | undefined;
  let forget: ((turn: number) => Promise<unknown>) | undefined;
  let offer = idle;
  function publish(value: Offer) {
    offer = value;
    for (const notify of listeners) notify();
  }
  function clear() {
    if (offer.state === "ready") void forget?.(offer.turn).catch(() => {});
    current?.stop.abort();
    current = undefined;
    if (offer !== idle) publish(idle);
  }

  contribute(host, next.id("worker"), self => {
    const settings = self.registry(SessionSettings);
    const runtime = self.registry(WorkerRuntime);
    const held = self.registry(HeldThings);
    const providers = self.registry(ModelProviderCode);
    const pending = self.writable<Turn | undefined>(undefined);
    const busy = self.writable(0);
    self.contribute(WorkerBusy, busy);
    let choice: ModelChoice | null | undefined;

    const cache = self.get(Latest, {});
    forget = turn => cache.forget({ turn }, BACKGROUND_CONTEXT);
    let began = false;
    // A cold worker can recover only the exact last answer, never trigger another
    // prediction. A live run or a change during these reads always wins.
    self.on(self.registry(SessionHarness), async ({ value: open }, ctx) => {
      if (!open || began) return;
      try {
        const saved = await cache.read({}, ctx);
        if (!saved || began) return;
        const now = await until(settings, s => s !== undefined, ctx);
        if (!now?.known || now.ended || now.main !== saved.main || began) return;
        const conversation = await open.durable.conversation(conversationId(now.main), ctx);
        if (!conversation) return;
        const latest = await conversation.commit(async tx => {
          if ((await tx.doc(LiveDoc, conversation.id)).run) return undefined;
          const page = await tx.scanEntries({ conversationId: conversation.id, order: "descending" }, 1);
          return page.items[0]?.id;
        }, ctx);
        const live = settings.value;
        if (began || open.closing || !live?.known || live.ended || live.main !== saved.main) return;
        const model = live.conversations.get(live.main)?.model ?? live.model;
        if (latest !== saved.turn || model?.provider !== saved.choice.provider || model?.model !== saved.choice.model) {
          await cache.forget({ turn: saved.turn }, ctx);
          return;
        }
        current = { main: saved.main, answer: saved.turn, person: saved.person, choice: saved.choice, stop: new AbortController() };
        publish({ turn: saved.turn, state: "ready", text: saved.text });
      } catch { /* Optional cache: never obstruct normal chat on startup. */ }
    });

    self.on(settings, ({ value: now }) => {
      if (!current) return;
      const model = now?.known ? now.conversations.get(now.main)?.model ?? now.model : null;
      if (!now?.known || now.ended || now.main !== current.main ||
          model?.provider !== current.choice.provider || model?.model !== current.choice.model) clear();
    });
    self.contribute(HarnessPlugins, [defineExtension({
      name: next.id("answers"),
      hooks: [hook(GenerationTask, {
        beforeRequest(_request, api) {
          const now = settings.value;
          if (now?.known && api.conversationId === conversationId(now.main)) {
            began = true;
            clear();
            choice = now.conversations.get(now.main)?.model ?? now.model;
          }
          return undefined;
        },
        onRunEnd(end, api) {
          const now = settings.value;
          if (!now?.known || now.ended || api.conversationId !== conversationId(now.main)) return;
          began = true;
          clear();
          if (!choice || end.kind !== "answered" || end.reason !== "answer" || end.cut) return;
          const item = { main: now.main, choice, first: end.first, answer: end.answer, api, stop: new AbortController() };
          current = item;
          pending.set(item);
        },
      })],
    })]);

    // The run has already committed. A background request never holds up a reply.
    self.on(pending, async ({ value: item }, ctx) => {
      if (!item || current !== item) return;
      pending.set(undefined);
      busy.set(1);
      const { api, answer: turn, choice } = item;
      const signal = AbortSignal.any([item.stop.signal, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
      let timeout: AbortSignal | undefined;
      try {
        const entries = await history(api, item.first, turn, signal, ctx);
        if (current !== item || signal.aborted) return;
        const author = inputAuthor(entries[1]);
        const answer = entries[0]?.model?.[0];
        if (author?.kind !== "person" || answer?.role !== "assistant" || answer.stopReason !== "stop") return clear();
        const lines = excerpt(entries, author.person);
        if (lines.length < 2 || lines.at(-1)?.role !== "assistant") return clear();
        item.person = author.person;
        publish({ turn, state: "pending", text: "" });
        // Allow queued work to start and mounted composers with drafts to decline.
        await delay(100, undefined, { signal });
        const live = await api.snapshot(LiveDoc, api.conversationId, ctx);
        if (current !== item || signal.aborted) return;
        if (live?.run) return clear();
        // Resolve the account, not the backend name recorded in answer.provider.
        const config = await runtime.value.host.root(async root => {
          const ref = await root.get(Selection, { person: author.person });
          return ref.config.value;
        }, withAbortSignal(AbortSignal.any([signal, AbortSignal.timeout(3000)]), ctx));
        if (current !== item || signal.aborted) return;
        // Never silently switch accounts if the chosen provider isn't available here.
        const target = config.target ?? choice;
        if (choice.model !== answer.model) return publish({ turn, state: "error", text: "" });
        timeout = AbortSignal.timeout(10000);
        const budget = AbortSignal.any([signal, timeout]);
        const models = api.models;
        const model = models.getModel(target.provider, target.model);
        const selected = model ? { models, model } : config.target && await selectedModel(
          config.target, runtime.value, held.value, kind => providers.value.get(kind)?.value, ctx, budget,
        );
        if (current !== item || signal.aborted) return;
        if (!selected) return publish({ turn, state: "error", text: "" });
        const text = await predict(selected.models, selected.model, lines, budget, config.thinking);
        if (current !== item || signal.aborted) return;
        if (timeout.aborted) return publish({ turn, state: "timeout", text: "" });
        if (!text) return publish({ turn, state: "none", text: "" });
        publish({ turn, state: "ready", text });
        // Send before yielding so that a later dismissal is ordered after put.
        await cache.put({ main: item.main, choice, person: author.person, turn, text }, ctx).catch(() => {});
      } catch {
        if (current === item && !signal.aborted)
          publish({ turn, state: timeout?.aborted ? "timeout" : "error", text: "" });
      } finally {
        busy.set(0);
      }
    });
  });

  host.serve(Prediction, (_params, principal, _admitted, self) => {
    const mine = () => principal?.kind === "person" && principal.person === current?.person;
    const snapshot = () => mine() ? offer : idle;
    return {
      offer: () => self.follow(async (observer, ctx) => {
        let value = snapshot();
        const notify = () => {
          const updated = snapshot();
          if (value === updated) return;
          value = updated;
          observer.advance({ kind: "value", value, ops: [["r", value]], retired: false }, ctx);
        };
        listeners.add(notify);
        return { value, detach() { listeners.delete(notify); } };
      }),
      dismiss: async ({ turn }) => {
        if (mine() && current?.answer === turn) clear();
        return null;
      },
    };
  }, { admit: admitBySessionAccess(Prediction) });
});
