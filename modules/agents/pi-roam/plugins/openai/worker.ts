import { defineFacet, invalid, method, nul, obj, type Provider, type Static, union, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitBySessionAccess, defineExtension, GenerationTask, hook, LiveDoc, type Message, type SimpleStreamOptions } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type InterfaceHeld, SessionHarness, SessionSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ASTRA, Choice, messages as labels, Mode, openai, Setting, Target } from "./plugin.ts";
import { ChatGPTRequest, defaults, direct, PersistentRequest } from "./requests.ts";

type AstraRequest = ChatGPTRequest | PersistentRequest;

const Saved = openai.document("saved", {
  version: 1, schema: obj({ target: union([Target, nul()]) }), initial: () => ({ target: null }),
  persist: true, checkpointWhen: () => true,
});
const Store = openai.local("store", {
  version: 2, params: {}, members: { choice: Choice, set: method(Setting) },
});

// Model.provider is a Roam thing id, not "openai". Check the actual account without reading its credentials.
type Accounts = readonly InterfaceHeld<typeof ModelProvider>[];
export function openAIAccount(accounts: Accounts, id: string) {
  const row = accounts.find(t => t.thing === id);
  if (!row?.granted.has("use")) return;
  const { providerType, method } = row.ref.info.value;
  if (providerType === "openai") return method;
}

// Cache warming keeps the stream callback but not onPayload. Give it only a
// detachable observer, not the request, its transcript, or the generation options.
function streamObserver(slot: { current?: PersistentRequest }, next: SimpleStreamOptions["onProviderStreamEvent"]) {
  const observe: SimpleStreamOptions["onProviderStreamEvent"] = (event, sent) => {
    slot.current?.observe(event);
    return next?.(event, sent);
  };
  return observe;
}

// Durable exposes an outbound payload hook but no raw SSE hook. Bind pi-ai's stream observer to
// exactly one generation using a private message identity. No replacement provider, extra request,
// credential lookup, or global fetch patch. Restore the held method before dispatch (also on abort).
export function observeOnce(provider: Provider, marker: Message, request: AstraRequest) {
  const original = provider.streamSimple;
  const restore = () => { if (provider.streamSimple === wrapped) provider.streamSimple = original; };
  const wrapped: Provider["streamSimple"] = (model, transcript, options) => {
    if (!transcript.messages.includes(marker)) return original.call(provider, model, transcript, options);
    restore();
    if (model.id !== ASTRA || !direct(model)) throw new Error("Persistent Astra requires direct OpenAI Responses.");

    const slot: { current?: PersistentRequest } = {};
    let signal = options?.signal;
    if (request instanceof ChatGPTRequest) {
      const cutoff = AbortSignal.timeout(Math.max(0, request.expiresAt - Date.now()));
      signal = signal ? AbortSignal.any([signal, cutoff]) : cutoff;
    } else slot.current = request;
    const stream = original.call(provider, model, transcript, {
      ...options, signal,
      // Durable reports and skips hook exceptions. Reject here, in pi-ai, before the HTTP request.
      async onPayload(payload, sent) {
        if (sent.provider !== "openai" || sent.id !== ASTRA || !direct(sent)) {
          throw new Error("Persistent Astra requires direct OpenAI Responses.");
        }
        request.connected = true;
        const body = await options?.onPayload?.(payload, sent) ?? payload;
        return request.payload(body);
      },
      onProviderStreamEvent: slot.current ? streamObserver(slot, options?.onProviderStreamEvent) : options?.onProviderStreamEvent,
    });
    const detach = () => { delete slot.current; };
    void stream.result().then(detach, detach);
    return stream;
  };
  provider.streamSimple = wrapped;
  return restore;
}

function same(a: Static<typeof Target> | null | undefined, b: Static<typeof Target>) {
  return a?.conversation === b.conversation && a.provider === b.provider;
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
      await saved.change(draft => { if (same(draft.target, target)) draft.target = null; }, ctx);
    });
    const choice = self.derive([settings, held, saved], ([now, holding, state]) => {
      const target = selected(now);
      if (!target || !openAIAccount(holding, target.provider)) return null;
      return { target, enabled: same(state.target, target) };
    });

    let pending: { conversation: number; task: number; request: AstraRequest; restore: () => void } | undefined;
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
          const method = openAIAccount(held.value, model.provider);
          if (!method) return;
          const run = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run;
          if (run?.first === undefined) return;
          let request: AstraRequest;
          if (method === "oauth") {
            // Durable retains the original entry across tool rounds, retries and compaction.
            const startedAt = (await api.entry(run.first, ctx))?.model?.[0]?.timestamp;
            if (startedAt === undefined) return;
            request = new ChatGPTRequest(startedAt);
          } else {
            request = new PersistentRequest(model.provider, messages, run.first);
          }
          // If compaction removed even the latest tool round, recover only this run's cutoff.
          if (request instanceof PersistentRequest && run.turns && !request.deadline) {
            let cursor;
            do {
              const page = await api.entries({ minEntryId: run.first, order: "descending" }, 8, cursor, ctx);
              for (const entry of page.items) {
                if (request.recover(entry.model?.[0])) break;
              }
              cursor = page.next;
            } while (cursor && !request.deadline);
            if (!request.deadline) return;
          }
          const provider = api.models.getProvider(model.provider);
          const last = messages.at(-1);
          if (!provider || !last || ctx.abortSignal?.aborted || !same(saved.value.target, target)) return;
          const marker = { ...last };
          const restore = observeOnce(provider, marker, request);
          const cancel = () => { if (pending?.request === request) clear(); };
          ctx.abortSignal?.addEventListener("abort", cancel, { once: true });
          pending = {
            conversation: api.conversationId, task: api.taskId, request,
            restore() { ctx.abortSignal?.removeEventListener("abort", cancel); restore(); },
          };
          return { messages: [...messages.slice(0, -1), marker] };
        },
        beforeProviderRequest({ model, payload }, api) {
          const target = saved.value.target;
          if (target && conversationId(target.conversation) === api.conversationId &&
              model.provider === target.provider && model.id === ASTRA &&
              (pending?.task !== api.taskId || !pending.request.connected)) {
            // A stale agent, lost marker, replaced provider or failed preflight
            // must not silently send fixed effort. Durable swallows hook throws;
            // abort serialization in pi-ai instead, before any network I/O.
            if (pending?.task === api.taskId) clear();
            return { payload: { toJSON() { throw new Error("Could not attach the persistent Astra clock. Please retry."); } } };
          }
          if (!direct(model) || !openAIAccount(held.value, model.provider)) return;
          const body = defaults(model.id, payload);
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
      async set({ target, enabled }, ctx) {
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
        await saved.change(draft => { draft.target = enabled ? target : null; }, ctx);
        return null;
      },
    };
  });
  host.serve(Mode, (_params, _principal, _admitted, self) => {
    const store = self.get(Store, {});
    return { choice: () => store.choice, set: (value, ctx) => store.set(value, ctx) };
  }, { admit: admitBySessionAccess(Mode) });
});
