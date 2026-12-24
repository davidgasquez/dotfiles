import { setTimeout as delay } from "node:timers/promises";
import {
  BACKGROUND_CONTEXT, type Context, defineFacet, int, method, nul, obj,
  PersonId, union, until, withAbortSignal, withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, inputAuthor, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, defineExtension, type EntryId, GenerationTask, hook,
  type HookApi, LiveDoc, ROOT_CONVERSATION_ID, type RunEndApi, WorkerBusy,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { backgroundModels } from "./selected-model.ts";
import { Latest } from "./cache.ts";
import { history } from "./history.ts";
import { defaultName, generateTitle, opening } from "./title.ts";
import { next, Offer, Prediction } from "./plugin.ts";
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

const Work = next.local("worker", {
  version: 1, params: {},
  members: {
    latest: union([obj({ person: PersonId, offer: Offer }), nul()]),
    dismiss: method(obj({ person: PersonId, turn: int() })),
  },
});

function sameModel(a: ModelChoice | null | undefined, b: ModelChoice) {
  return a?.provider === b.provider && a.model === b.model;
}

export default defineFacet(host => {
  host.serve(Work, (_params, self) => {
    const settings = self.registry(SessionSettings);
    const { preferences, resolve } = backgroundModels(self);
    const sessions = self.registry(SessionHarness);
    const busy = self.writable(0);
    self.contribute(WorkerBusy, busy);
    const mainModel = (now: typeof settings.value) =>
      now?.known ? now.conversations.get(now.main)?.model ?? now.model : null;

    // Hooks never wait for model calls. The two jobs can overlap; each keeps only its latest pending input.
    function background<T>(run: (item: T, ctx: Context) => Promise<void>) {
      const pending = self.writable<T | undefined>(undefined);
      self.on(pending, async ({ value }, ctx) => {
        if (value === undefined) return;
        pending.set(undefined);
        busy.set(busy.value + 1);
        try { await run(value, ctx); }
        finally { if (!ctx.abortSignal?.aborted) busy.set(busy.value - 1); }
      });
      return (item: T) => pending.set(item);
    }

    const since = Date.now();
    let began = false;
    const title = background<{ api: HookApi; choice: ModelChoice }>(async ({ api, choice }, ctx) => {
      const wait = withAbortSignal(AbortSignal.timeout(3000), ctx);
      try {
        const first = await opening(api, since, wait);
        if (!first) return;
        const open = await until(sessions, value => !!value, wait);
        if (!open || open.closing) return;
        await open.ready(wait);
        const here = open.objects?.here;
        if (!here || !withTicks(here, "rename")) return;
        // Only replace Pi's first-message name, never a manual rename during generation.
        const expected = defaultName(first.text);
        if (!expected) return;
        await until(here.info, info => info.name === expected, wait);
        const signal = AbortSignal.any([AbortSignal.timeout(20000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
        const config = await preferences(first.person, ctx, signal);
        const selected = await resolve(api.models, choice, config, ctx, signal);
        if (!selected || signal.aborted) return;
        const name = await generateTitle(selected, first.text, signal, ctx.telemetry);
        const now = settings.value;
        if (name && name !== expected && !signal.aborted && !open.closing && sessions.value === open &&
            now?.known && !now.ended && conversationId(now.main) === api.conversationId && here.info.value.name === expected)
          await withTicks(here, "rename")?.setName({ name }, ctx);
      } catch { /* Optional: keep Pi's name on timeout or provider failure. */ }
    });

    let request: { main: ConversationKey; choice: ModelChoice } | undefined;
    let current: Active | undefined;
    const latest = self.writable<{ person: PersonId; offer: Offer } | null>(null);
    function publish(offer: Offer) {
      if (current?.person) latest.set({ person: current.person, offer });
    }
    async function clear() {
      const offer = latest.value?.offer;
      current?.stop.abort();
      current = undefined;
      latest.set(null);
      if (offer?.state === "ready") await cache.forget({ turn: offer.turn }, BACKGROUND_CONTEXT).catch(() => {});
    }

    const cache = self.get(Latest, {});
    // A cold worker can recover only the exact last answer, never trigger another
    // prediction. A live run or a change during these reads always wins.
    self.on(sessions, async ({ value: open }, ctx) => {
      if (!open || open.closing || began || current) return;
      try {
        const saved = await cache.read({}, ctx);
        if (!saved || began) return;
        const now = await until(settings, s => s !== undefined, ctx);
        if (!now?.known || now.ended || now.main !== saved.main || began) return;
        const conversation = await open.durable.conversation(conversationId(now.main), ctx);
        if (!conversation) return;
        const [{ items }, snapshot] = await Promise.all([
          conversation.entries({ order: "descending" }, 1, undefined, ctx),
          open.durable.snapshot(LiveDoc, conversation.id, ctx),
        ]);
        if (snapshot?.run) return;
        const live = settings.value;
        if (began || open.closing || !live?.known || live.ended || live.main !== saved.main) return;
        if (items[0]?.id !== saved.turn || !sameModel(mainModel(live), saved.choice)) {
          await cache.forget({ turn: saved.turn }, ctx);
          return;
        }
        current = { main: saved.main, answer: saved.turn, person: saved.person, choice: saved.choice, stop: new AbortController() };
        publish({ turn: saved.turn, state: "ready", text: saved.text });
      } catch { /* Optional cache: never obstruct normal chat on startup. */ }
    });

    self.on(settings, ({ value: now }) => {
      const model = mainModel(now);
      const matches = (item: { main: ConversationKey; choice: ModelChoice }) =>
        now?.known && !now.ended && now.main === item.main && sameModel(model, item.choice);
      if (request && !matches(request)) request = undefined;
      if (current && !matches(current)) clear();
    });
    self.contribute(HarnessPlugins, [defineExtension({
      name: next.id("answers"),
      hooks: [hook(GenerationTask, {
        beforeRequest(_request, api) {
          const now = settings.value;
          if (now?.known && api.conversationId === conversationId(now.main)) {
            clear();
            const choice = mainModel(now);
            request = choice ? { main: now.main, choice } : undefined;
            if (!began && choice && api.conversationId === ROOT_CONVERSATION_ID) {
              title({ api, choice });
            }
            began = true;
          }
          return undefined;
        },
        onRunEnd(end, api) {
          const now = settings.value;
          if (!now?.known || now.ended || api.conversationId !== conversationId(now.main)) return;
          began = true;
          clear();
          const choice = request?.main === now.main ? request.choice : undefined;
          request = undefined;
          if (!choice || !sameModel(mainModel(now), choice) ||
              end.kind !== "answered" || end.reason !== "answer" || end.cut) return;
          const item = { main: now.main, choice, first: end.first, answer: end.answer, api, stop: new AbortController() };
          current = item;
          suggest(item);
        },
      })],
    })]);

    // The run has already committed. A background request never holds up a reply.
    const suggest = background<Turn>(async (item, ctx) => {
      if (current !== item) return;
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
        const config = await preferences(author.person, ctx, signal);
        if (current !== item || signal.aborted) return;
        timeout = AbortSignal.timeout(10000);
        const budget = AbortSignal.any([signal, timeout]);
        const selected = await resolve(api.models, choice, config, ctx, budget);
        if (current !== item || signal.aborted) return;
        if (timeout.aborted) return publish({ turn, state: "timeout", text: "" });
        if (!selected) return publish({ turn, state: "error", text: "" });
        const text = await predict(selected, lines, budget, ctx.telemetry);
        if (current !== item || signal.aborted) return;
        if (timeout.aborted) return publish({ turn, state: "timeout", text: "" });
        if (!text) return publish({ turn, state: "none", text: "" });
        publish({ turn, state: "ready", text });
        // Send before yielding so that a later dismissal is ordered after put.
        await cache.put({ main: item.main, choice, person: author.person, turn, text }, ctx).catch(() => {});
      } catch {
        if (current === item && !signal.aborted)
          publish({ turn, state: timeout?.aborted ? "timeout" : "error", text: "" });
      }
    });
    return {
      latest: self.derive([latest], ([value]) => value),
      dismiss: async ({ person, turn }) => {
        if (current?.person === person && current.answer === turn) await clear();
        return null;
      },
    };
  });

  host.serve(Prediction, (_params, principal, _admitted, self) => {
    const worker = self.get(Work, {});
    const person = principal.kind === "person" ? principal.person : undefined;
    const offer = self.derive([worker.latest], ([item]) => item && item.person === person ? item.offer : idle);
    return {
      offer: () => offer,
      dismiss: async ({ turn }, ctx) => person ? worker.dismiss({ person, turn }, ctx) : null,
    };
  }, { admit: admitBySessionAccess(Prediction) });
});
