import { type Context, defineFacet, invalid, method, nul, obj, type Static, union, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitBySessionAccess, defineExtension, GenerationTask, hook, LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type InterfaceHeld, SessionHarness, SessionSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ASTRA, Choice, messages as labels, Mode, openai, Setting, Target } from "./plugin.ts";
import { direct, Persistent, priority } from "./requests.ts";

const Saved = openai.document("saved", {
  version: 1, schema: obj({ target: union([Target, nul()]) }), initial: () => ({ target: null }),
  persist: true, checkpointWhen: () => true,
});
const Store = openai.local("store", {
  version: 2, params: {}, members: { choice: Choice, set: method(Setting) },
});

// Model.provider is a Roam thing id. Check the actual account without reading credentials.
type Accounts = readonly InterfaceHeld<typeof ModelProvider>[];
function codex(accounts: Accounts, id: string) {
  return accounts.some(row => row.thing === id && row.granted.has("use") && row.ref.info.value.providerType === "openai-codex");
}

function same(a: Static<typeof Target> | null | undefined, b: Static<typeof Target>) {
  return a?.conversation === b.conversation && a.provider === b.provider;
}

async function changeMode(task: "set_mode" | "reset_mode", ctx: Context, change: () => Promise<boolean>) {
  const start = performance.now();
  let changed: boolean | undefined;
  try {
    changed = await change();
    return null;
  } finally {
    if (changed !== false) {
      const outcome = changed ? "success" : ctx.abortSignal?.aborted ? "cancelled" : "error";
      process.stderr.write(`david.openai: task=${task} outcome=${outcome} ms=${Math.round(performance.now() - start)}\n`);
    }
  }
}

function selected(now: SessionSettings | null | undefined) {
  if (!now?.known || now.ended) return undefined;
  const model = now.conversations.get(now.main)?.model ?? now.model;
  return model?.model === ASTRA ? { conversation: now.main, provider: model.provider } : null;
}

export default defineFacet(host => {
  host.serve(Store, (_params, self) => {
    const saved = self.document(Saved);
    // Interface slots use installation directory names, not manifest IDs.
    // Ask the harness for the held accounts directly rather than guessing a slot.
    const held = self.writable<Accounts>([]);
    thingHarness(self, ModelProvider, accounts => ({ effect: async () => held.set(accounts) }));
    const settings = self.registry(SessionSettings);
    const harness = self.registry(SessionHarness);
    // Forget consent on a real model/account switch, not a transient loss of the holding.
    self.on(settings, async ({ value: now }, ctx) => {
      const value = selected(now);
      const target = saved.value.target;
      if (value === undefined || !target || same(value, target)) return;
      await changeMode("reset_mode", ctx, () => saved.change(draft => {
        if (!same(draft.target, target)) return false;
        draft.target = null;
        return true;
      }, ctx));
    });
    const choice = self.derive([settings, held, saved], ([now, holding, state]) => {
      const target = selected(now);
      if (!target || !codex(holding, target.provider)) return null;
      return { target, enabled: same(state.target, target) };
    });

    let pending: { conversation: number; task: number; request: Persistent; restore: () => void } | undefined;
    const clear = () => { pending?.restore(); pending = undefined; };
    self.open(async () => ({}), clear);
    self.contribute(HarnessPlugins, [defineExtension({
      name: openai.id("requests"),
      hooks: [hook(GenerationTask, {
        async beforeRequest({ messages }, api, ctx) {
          // A concurrent subagent must not disarm the main request. Clean up
          // before any other early return, including a change of main conversation.
          const target = saved.value.target;
          const active = target && api.conversationId === conversationId(target.conversation);
          if (active || pending?.conversation === api.conversationId) clear();
          if (!active) return;
          const { model } = await api.agent(ctx);
          if (model?.modelId !== ASTRA || model.provider !== target.provider) return;
          if (!codex(held.value, model.provider)) return;
          // Durable retains the original entry across tool rounds, retries and compaction.
          const run = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run;
          if (run?.first === undefined) return;
          const startedAt = (await api.entry(run.first, ctx))?.model?.[0]?.timestamp;
          if (startedAt === undefined) return;
          const request = new Persistent(startedAt);
          const provider = api.models.getProvider(model.provider);
          const last = messages.at(-1);
          if (!provider || !last || ctx.abortSignal?.aborted || !same(saved.value.target, target)) return;
          const marker = { ...last };
          const restore = request.attach(provider, marker);
          const cancel = () => { if (pending?.request === request) clear(); };
          ctx.abortSignal?.addEventListener("abort", cancel, { once: true });
          pending = {
            conversation: api.conversationId, task: api.taskId, request,
            restore() { ctx.abortSignal?.removeEventListener("abort", cancel); restore(); },
          };
          return { messages: [...messages.slice(0, -1), marker] };
        },
        beforeProviderRequest({ model, payload }, api) {
          if (!direct(model)) return;
          const target = saved.value.target;
          if (target && conversationId(target.conversation) === api.conversationId &&
              model.provider === target.provider && model.id === ASTRA &&
              (pending?.task !== api.taskId || !pending.request.connected)) {
            // A stale agent, lost marker, replaced provider or failed preflight
            // must not silently send fixed effort. Durable swallows hook throws;
            // abort serialization in pi-ai instead, before any network I/O.
            if (pending?.task === api.taskId) clear();
            return { payload: { toJSON() { throw new Error("Could not attach the persistent Astra deadline. Please retry."); } } };
          }
          if (!codex(held.value, model.provider)) return;
          const body = priority(model, payload);
          return body && { payload: body };
        },
        afterResponse(message, api) {
          if (pending?.task !== api.taskId) return;
          const { request } = pending;
          clear();
          request.finish(message);
        },
        onRunEnd(_end, api) {
          if (pending?.conversation === api.conversationId) clear();
        },
      })],
    })]);
    return {
      choice,
      set: ({ target, enabled }, ctx) => changeMode("set_mode", ctx, async () => {
        const checkTarget = () => {
          if (!same(choice.value?.target, target)) {
            throw invalid("args", "openai: stale target", { message: labels.message("stale") });
          }
        };
        checkTarget();
        const open = await until(harness, value => value !== undefined, ctx);
        if (!open || open.closing) throw invalid("args", "openai: unavailable", { message: labels.message("unavailable") });
        const live = await open.durable.snapshot(LiveDoc, conversationId(target.conversation), ctx);
        if (live?.run) throw invalid("args", "openai: busy", { message: labels.message("busy") });
        checkTarget();
        return saved.change(draft => {
          const changed = enabled ? !same(draft.target, target) : draft.target !== null;
          draft.target = enabled ? target : null;
          return changed;
        }, ctx);
      }),
    };
  });
  host.serve(Mode, (_params, _principal, _admitted, self) => {
    const store = self.get(Store, {});
    return { choice: () => store.choice, set: (value, ctx) => store.set(value, ctx) };
  }, { admit: admitBySessionAccess(Mode) });
});
