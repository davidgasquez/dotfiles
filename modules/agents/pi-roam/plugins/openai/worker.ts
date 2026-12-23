import { bool, defineFacet, method, nul, obj, type Provider, type Static, union } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitBySessionAccess, defineExtension, GenerationTask, hook, LiveDoc, type Message } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, HeldThings, type Holding, interfaceSlot, type InterfaceHeld, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { ASTRA, Choice, Mode, openai, Target } from "./plugin.ts";
import { defaults, direct, PersistentRequest } from "./requests.ts";

const Saved = openai.document("saved", {
  version: 1, schema: obj({ target: union([Target, nul()]) }), initial: () => ({ target: null }),
  persist: true, checkpointWhen: () => true,
});
const Store = openai.local("store", {
  version: 1, params: {}, members: { choice: Choice, set: method(obj({ target: Target, enabled: bool() })) },
});

// Model.provider is a Roam thing id, not "openai". Check the actual account without reading its credentials.
export function openAIAccount(holding: Holding | null | undefined, id: string) {
  const things = holding?.things.get(interfaceSlot(ModelProvider.name, "providers"))
    ?? holding?.things.get(interfaceSlot(ModelProvider.name, "pi.providers"));
  const row = things?.find(t => t.thing === id) as InterfaceHeld<typeof ModelProvider> | undefined;
  if (!row?.granted.has("use")) return false;
  // Both ChatGPT OAuth and API keys use the same direct Responses endpoint.
  return row.ref.info.value.providerType === "openai";
}

// Durable exposes an outbound payload hook but no raw SSE hook. Bind pi-ai's stream observer to
// exactly one generation using a private message identity. No replacement provider, extra request,
// credential lookup, or global fetch patch. Restore the held method before dispatch (also on abort).
export function observeOnce(provider: Provider, marker: Message, request: PersistentRequest) {
  const original = provider.streamSimple;
  const restore = () => { if (provider.streamSimple === wrapped) provider.streamSimple = original; };
  const wrapped: Provider["streamSimple"] = (model, transcript, options) => {
    if (!transcript.messages.includes(marker) || model.id !== ASTRA || !direct(model)) {
      return original.call(provider, model, transcript, options);
    }
    restore();

    return original.call(provider, model, transcript, {
      ...options,
      // Hook exceptions alone are reported and skipped by Durable. Check conflicts here instead,
      // inside pi-ai, so a failed preflight actually stops the HTTP request.
      async onPayload(payload, sent) {
        const body = await options?.onPayload?.(payload, sent) ?? payload;
        if (sent.provider !== "openai" || sent.id !== ASTRA || !direct(sent)) return body;
        request.connected = true;
        return request.payload(body);
      },
      onProviderStreamEvent(event, sent) {
        request.observe(event);
        return options?.onProviderStreamEvent?.(event, sent);
      },
    });
  };
  provider.streamSimple = wrapped;
  return restore;
}

function same(a: Static<typeof Target> | null, b: Static<typeof Target>) {
  return a?.conversation === b.conversation && a.provider === b.provider;
}

export default defineFacet(host => {
  host.serve(Store, (_params, self) => {
    const saved = self.document(Saved);
    const held = self.registry(HeldThings);
    const settings = self.registry(SessionSettings);
    const choice = self.derive([settings, held, saved], ([now, holding, state]) => {
      if (!now?.known || now.ended) return null;
      const model = now.conversations.get(now.main)?.model ?? now.model;
      if (model?.model !== ASTRA || !openAIAccount(holding, model.provider)) return null;
      const target = { conversation: now.main, provider: model.provider };
      return { ...target, enabled: same(state.target, target) };
    });

    let pending: { conversation: number; task: number; request: PersistentRequest; restore: () => void } | undefined;
    const clear = () => { pending?.restore(); pending = undefined; };
    self.open(async () => ({}), clear);
    self.contribute(HarnessPlugins, [defineExtension({
      name: openai.id("requests"),
      hooks: [hook(GenerationTask, {
        async beforeRequest({ messages }, api, ctx) {
          const active = choice.value;
          if (!active?.enabled || api.conversationId !== conversationId(active.conversation) ||
              !openAIAccount(held.value, active.provider)) return;
          clear();
          const run = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run;
          const request = new PersistentRequest(active.provider, messages, run?.first);
          // If compaction removed even the latest tool round, recover only this run's cutoff.
          if (run?.turns && run.first && !request.deadline) {
            let cursor;
            do {
              const page = await api.entries({ minEntryId: run.first, order: "descending" }, 8, cursor, ctx);
              for (const entry of page.items) {
                if (request.recover(entry.model?.[0])) break;
              }
              cursor = page.next;
            } while (cursor && !request.deadline);
          }
          const provider = api.models.getProvider(active.provider);
          const last = messages.at(-1);
          if (!provider || !last) return;
          const marker = { ...last };
          pending = { conversation: api.conversationId, task: api.taskId, request, restore: observeOnce(provider, marker, request) };
          return { messages: [...messages.slice(0, -1), marker] };
        },
        beforeProviderRequest({ model, payload }) {
          if (!direct(model) || !openAIAccount(held.value, model.provider)) return;
          const body = defaults(model.id, payload);
          return body && { payload: body };
        },
        afterResponse(message, api) {
          if (pending?.task !== api.taskId) return;
          if (pending.request.connected) pending.request.finish(message);
          clear();
        },
        onRunEnd(_end, api) {
          if (pending?.conversation === api.conversationId) clear();
        },
      })],
    })]);
    return {
      choice,
      async set({ target, enabled }, ctx) {
        if (!same(choice.value, target)) throw new Error("Switch back to the original Astra conversation first.");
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
