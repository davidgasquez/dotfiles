import { setTimeout as delay } from "node:timers/promises";
import {
  BACKGROUND_CONTEXT, type Context, defineFacet, int, method, nul, obj,
  PersonId, reportError, union, until, withAbortSignal, withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, inputAuthor, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, type AssistantMessage, defineExtension, type EntryId, GenerationTask, hook,
  type HookApi, LiveDoc, type Models, recordUsage, ROOT_CONVERSATION_ID, type RunEndApi, WorkerBusy,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { backgroundModels } from "./selected-model.ts";
import { Latest } from "./cache.ts";
import { history } from "./history.ts";
import { defaultName, firstAnswer, generateTitle, opening, visibleAnswer } from "./title.ts";
import { next, Offer, Prediction, Retitle, TitleResult } from "./plugin.ts";
import { excerpt, predict, signedOff } from "./predict.ts";

type Active = {
  main: ConversationKey;
  answer: number;
  choice: ModelChoice;
  stop: AbortController;
  person?: PersonId;
};
type Turn = Active & { first: EntryId; answer: EntryId; api: RunEndApi };

type Outcome = "success" | "ready" | "skipped" | "invalid" | "none" | "cancelled" | "timeout" |
  "model_unavailable" | "provider_error" | "filtered" | "setup_timeout" | "error";

function log(task: "title" | "suggest", started: number, outcome: Outcome, signal?: AbortSignal, timeout?: AbortSignal) {
  // Skipping a suggestion aborts its own signal. Don't reclassify a completed rename or published offer either.
  if (outcome !== "success" && outcome !== "ready" && !(task === "suggest" && outcome === "skipped")) {
    if (signal?.aborted) outcome = "cancelled";
    else if (timeout?.aborted) outcome = "timeout";
  }
  const ms = Math.round(performance.now() - started);
  process.stderr.write(`david.next-prompt: task=${task} outcome=${outcome} ms=${ms}\n`);
}

const idle: Offer = { turn: 0, state: "idle", text: "" };

const Work = next.local("worker", {
  version: 2, params: {},
  members: {
    latest: union([obj({ person: PersonId, offer: Offer }), nul()]),
    retitle: method(obj({ person: PersonId }), TitleResult),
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

    function account({ conversationId }: Pick<HookApi, "conversationId">, ctx: Context) {
      const open = sessions.value;
      return async ({ provider, model, usage }: AssistantMessage) => {
        if (!open || open.closing || sessions.value !== open) return;
        try {
          await open.durable.commit(tx => recordUsage(tx, conversationId, "models", `${provider}/${model}`, usage), BACKGROUND_CONTEXT);
        } catch { ctx.telemetry.addEvent("next-prompt.usage-error"); }
      };
    }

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
    type First = Awaited<ReturnType<typeof opening>>;
    type Attempt = { choice: ModelChoice; api: Pick<HookApi, "conversationId"> & { models?: Models }; person: PersonId };

    async function propose({ api, choice, person }: Attempt, text: string, fromAnswer: boolean, ctx: Context): Promise<TitleResult> {
      const started = performance.now();
      const timeout = AbortSignal.timeout(20000);
      const signal = AbortSignal.any([timeout, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
      let outcome: "success" | "model_unavailable" | "provider_error" | "invalid" = "model_unavailable";
      try {
        const config = await preferences(person, ctx, signal);
        const selected = await resolve(api.models, choice, config, ctx, signal);
        if (!selected || signal.aborted || selected.model.api === "antigravity-acp") {
          return { problem: signal.aborted ? "timeout" : outcome };
        }
        outcome = "provider_error";
        const name = await generateTitle({ ...selected, record: account(api, ctx) }, text, signal, ctx.telemetry, fromAnswer);
        if (signal.aborted) return { problem: "timeout" };
        if (!name) {
          outcome = "invalid";
          return { problem: outcome };
        }
        outcome = "success";
        return { name };
      } catch {
        return { problem: signal.aborted ? "timeout" : outcome === "provider_error" ? outcome : "model_unavailable" };
      } finally {
        log("title", started, outcome, ctx.abortSignal, timeout);
      }
    }

    // Only the opening run can consume this promise. The final answer may
    // arrive before the first title request finishes; neither hook waits.
    type Start = { api: HookApi; choice: ModelChoice; result: ReturnType<typeof Promise.withResolvers<First>> };
    let initial: Start | undefined;
    async function automatic(first: NonNullable<First>, api: HookApi | RunEndApi, choice: ModelChoice,
        ctx: Context, answer?: EntryId) {
      const open = sessions.value;
      const here = open?.objects?.here;
      const expected = defaultName(first.text);
      function unchanged() {
        const now = settings.value;
        return open && !open.closing && sessions.value === open && now?.known && !now.ended &&
          conversationId(now.main) === api.conversationId && here?.info.value.name === expected;
      }
      if (!here || !unchanged() || !withTicks(here, "rename")) return;
      const text = answer === undefined ? first.text : visibleAnswer(await api.entry(answer, ctx));
      if (!text) return;
      const result = await propose({ api, choice, person: first.person }, text, answer !== undefined, ctx);
      if ("problem" in result) return first;
      const { name } = result;
      if (name !== expected && !ctx.abortSignal?.aborted && unchanged()) {
        await withTicks(here, "rename")?.setName({ name }, ctx);
      }
    }

    const title = background<Start>(async ({ api, choice, result }, ctx) => {
      const started = performance.now();
      const setup = AbortSignal.timeout(3000);
      const wait = withAbortSignal(setup, ctx);
      let fallback: First;
      try {
        const first = await opening(api, since, wait);
        if (!first) return;
        const open = await until(sessions, value => !!value, wait);
        if (!open || open.closing) return;
        await open.ready(wait);
        const here = open.objects?.here;
        if (!here || !withTicks(here, "rename")) return;
        const expected = defaultName(first.text);
        if (!expected) return;
        await until(here.info, info => info.name === expected, wait);
        fallback = first.hasText ? await automatic(first, api, choice, ctx) : first;
      } catch {
        log("title", started, setup.aborted ? "setup_timeout" : "error", ctx.abortSignal);
      } finally {
        result.resolve(fallback);
      }
    });

    const retryTitle = background<{ start: Start; api: RunEndApi; answer: EntryId; first: EntryId }>(
      async ({ start, api, answer, first }, ctx) => {
        const prompt = await start.result.promise;
        if (!prompt || prompt.id !== first || ctx.abortSignal?.aborted) return;
        const started = performance.now();
        try { await automatic(prompt, api, start.choice, ctx, answer); }
        catch { log("title", started, "error", ctx.abortSignal); }
      });

    async function retitle({ person }: { person: PersonId }, ctx: Context): Promise<TitleResult> {
      const open = await until(sessions, value => !!value, ctx);
      if (!open || open.closing) return { problem: "changed" };
      await open.ready(ctx);
      const now = settings.value;
      if (!now?.known || now.ended) return { problem: "changed" };
      const choice = mainModel(now);
      if (!choice) return { problem: "model_unavailable" };
      const id = conversationId(now.main);
      const conversation = await open.durable.conversation(id, ctx);
      if (!conversation) return { problem: "empty" };
      const first = await opening(conversation, 0, ctx);
      if (!first) return { problem: "empty" };
      const attempt = { person, choice, api: { conversationId: id } };
      let result = first.hasText ? await propose(attempt, first.text, false, ctx) : undefined;
      if ((!result || "problem" in result) && !ctx.abortSignal?.aborted) {
        const reply = await firstAnswer(conversation, first.id, ctx);
        if (reply) result = await propose(attempt, reply, true, ctx);
      }
      const live = settings.value;
      if (!live?.known || live.ended || live.main !== now.main || open.closing) return { problem: "changed" };
      return result ?? { problem: "no_answer" };
    }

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

    function reset() {
      clear().catch(() => reportError("david.next-prompt: task=clear", "error", BACKGROUND_CONTEXT));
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
      if (current && !matches(current)) reset();
    });
    self.contribute(HarnessPlugins, [defineExtension({
      name: next.id("answers"),
      hooks: [hook(GenerationTask, {
        beforeRequest(_request, api) {
          const now = settings.value;
          if (now?.known && api.conversationId === conversationId(now.main)) {
            reset();
            const choice = mainModel(now);
            request = choice ? { main: now.main, choice } : undefined;
            if (!began && choice && api.conversationId === ROOT_CONVERSATION_ID) {
              initial = { api, choice, result: Promise.withResolvers<First>() };
              title(initial);
            }
            began = true;
          }
          return undefined;
        },
        onRunEnd(end, api) {
          const now = settings.value;
          if (!now?.known || now.ended || api.conversationId !== conversationId(now.main)) return;
          const start = initial;
          initial = undefined;
          began = true;
          reset();
          const choice = request?.main === now.main ? request.choice : undefined;
          request = undefined;
          if (!choice || !sameModel(mainModel(now), choice) ||
              end.kind !== "answered" || end.reason !== "answer" || end.cut) return;
          if (start) retryTitle({ start, api, answer: end.answer, first: end.first });
          const item = { main: now.main, choice, first: end.first, answer: end.answer, api, stop: new AbortController() };
          current = item;
          suggest(item);
        },
      })],
    })]);

    // The run has already committed. A background request never holds up a reply.
    const suggest = background<Turn>(async (item, ctx) => {
      if (current !== item) return;
      const started = performance.now();
      let result: Outcome = "error";
      function skip() {
        result = "skipped";
        return clear();
      }
      const { api, answer: turn, choice } = item;
      const signal = AbortSignal.any([item.stop.signal, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
      let timeout: AbortSignal | undefined;
      try {
        const entries = await history(api, item.first, turn, signal, ctx);
        if (current !== item || signal.aborted) return;
        const author = inputAuthor(entries[1]);
        const answer = entries[0]?.model?.[0];
        if (author?.kind !== "person" || answer?.role !== "assistant" || answer.stopReason !== "stop") return skip();
        const lines = excerpt(entries, author.person);
        if (lines.length < 2 || lines.at(-1)?.role !== "assistant" || signedOff(lines)) return skip();
        item.person = author.person;
        publish({ turn, state: "pending", text: "" });
        // Allow queued work to start and mounted composers with drafts to decline.
        await delay(300, undefined, { signal });
        const live = await api.snapshot(LiveDoc, api.conversationId, ctx);
        if (current !== item || signal.aborted) return;
        if (live?.run) return skip();
        result = "model_unavailable";
        const config = await preferences(author.person, ctx, signal);
        if (current !== item || signal.aborted) return;
        timeout = AbortSignal.timeout(10000);
        const budget = AbortSignal.any([signal, timeout]);
        const selected = await resolve(api.models, choice, config, ctx, budget);
        if (current !== item || signal.aborted) return;
        if (timeout.aborted) return publish({ turn, state: "timeout", text: "" });
        if (!selected) return publish({ turn, state: "error", text: "" });
        if (selected.model.api !== "antigravity-acp") result = "provider_error";
        const { text, outcome } = await predict({ ...selected, record: account(api, ctx) }, lines, budget, ctx.telemetry);
        if (current !== item || signal.aborted) return;
        if (timeout.aborted) return publish({ turn, state: "timeout", text: "" });
        result = outcome;
        if (!text) return publish({ turn, state: "none", text: "" });
        publish({ turn, state: "ready", text });
        // Send before yielding so that a later dismissal is ordered after put.
        await cache.put({ main: item.main, choice, person: author.person, turn, text }, ctx).catch(() => {});
      } catch {
        if (current === item && !signal.aborted)
          publish({ turn, state: timeout?.aborted ? "timeout" : "error", text: "" });
      } finally {
        log("suggest", started, result, signal, timeout);
        const outcome = signal.aborted ? "cancelled" : latest.value?.offer.state;
        if (item.person && outcome) ctx.telemetry.addEvent("next-prompt.outcome", { outcome });
      }
    });
    return {
      retitle,
      latest: self.derive([latest], ([value]) => value),
      dismiss: async ({ person, turn }) => {
        if (current?.person === person && current.answer === turn) await clear();
        return null;
      },
    };
  });

  host.serve(Retitle, (_params, principal, _admitted, self) => {
    const worker = self.get(Work, {});
    return {
      generate: async (_, ctx) => principal.kind === "person" ? worker.retitle({ person: principal.person }, ctx) : { problem: "changed" as const },
    };
  }, { admit: admitBySessionAccess(Retitle) });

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
