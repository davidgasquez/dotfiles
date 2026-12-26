import {
  type Context, type PersonId, type PiRoamPrincipal, type Provider, type Self,
  lit, method, obj, plugin, PluginError, Server, str, union, unknown, withAbortSignal, WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { CompatibleKind, ModelId, ModelProvider, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
  type AnyModel, createModels, isModelType, mergeHeaders, type Models, WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HeldThings, interfaceSlot, type InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode, type ModelProviderRequests } from "@earendil-works/pi-roam/v1/worker/providers";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type Config, Selection } from "./config.ts";

// Interface slots are keyed by the contributing Chord folder, not the manifest id.
const PROVIDER_SLOT = interfaceSlot(ModelProvider.name, "providers");

// Roam lazily loads just the chat models named by session settings. When a
// background model is not among them, ask for one definition, never change chat.
// Read-only wire mirror of pi.providers' WorkerDefinitions v1 (not re-exported
// on /worker/providers). The server checks the calling session's Use permission
// and current offer. Bind auth to that exact revision.
const Definitions = plugin("pi.providers").remote("worker-definitions", {
  version: 1, params: { workspace: WorkspaceId }, hostAddress: () => Server(),
  admission: obj({}), state: {},
  methods: {
    definition: method(obj({ provider: ProviderId, model: ModelId }), union([
      obj({ kind: lit("bound"), definition: unknown(), revision: str() }),
      obj({ kind: lit("plain"), definition: unknown() }),
    ])),
  },
  ticks: { worker: { gives: ["definition"] } },
});

export function backgroundModels(self: Self<PiRoamPrincipal>) {
  const runtime = self.registry(WorkerRuntime);
  const holding = self.registry(HeldThings);
  const providers = self.registry(ModelProviderCode);
  const loaded = new WeakMap<ModelProviderRequests, Promise<Provider>>();

  function loadCode(entry: ModelProviderRequests) {
    let loading = loaded.get(entry);
    if (!loading) {
      loading = entry.load();
      loaded.set(entry, loading);
      loading.catch(() => { if (loaded.get(entry) === loading) loaded.delete(entry); });
    }
    return loading;
  }

  function preferences(person: PersonId, ctx: Context, signal: AbortSignal) {
    return runtime.value.host.root(async root => (await root.get(Selection, { person })).config.value,
      withAbortSignal(AbortSignal.any([signal, AbortSignal.timeout(3000)]), ctx));
  }

  // A dedicated account must be usable in this session. Never substitute another one.
  async function resolve(models: Models | undefined, choice: ModelChoice, config: Config, ctx: Context, signal: AbortSignal) {
    const target = config.target ?? choice;
    const model = models?.getModel(target.provider, target.model);
    // A menu action on an idle session has no live generation hook or model catalog.
    const selected = model && models ? { models, model } : (config.target || !models) && await load(target, ctx, signal);
    if (selected) return { ...selected, thinking: config.thinking };
  }

  async function load(target: NonNullable<Config["target"]>, ctx: Context, signal: AbortSignal) {
    const held = holding.value?.things.get(PROVIDER_SLOT)?.find(h => h.thing === target.provider) as InterfaceHeld<typeof ModelProvider> | undefined;
    if (!held?.granted.has("use")) return;
    const loader = providers.value.get(held.kind)?.value;
    if (!loader) return;
    const budget = withAbortSignal(signal, ctx);
    return bindModel(async () => {
      const found = await runtime.value.host.root(async root => {
        const defs = await root.get(Definitions, { workspace: runtime.value.session });
        return defs.definition?.({ provider: target.provider, model: target.model }, root);
      }, budget);
      if (!found || signal.aborted) return;
      const definition = found.definition as AnyModel;
      if (definition.id !== target.model || !isModelType(definition, "chat") || definition.api === "antigravity-acp") return;
      const provider = await loadCode(loader);
      let streams = provider;
      if (found.kind === "bound" && !provider.chatApis?.includes(definition.api) &&
          !provider.getModels().some(m => m.api === definition.api)) {
        // Built-in accounts can have a custom model speaking a different API.
        const compatLoader = providers.value.get(CompatibleKind.name)?.value;
        const compatible = compatLoader && await loadCode(compatLoader);
        if (!compatible?.chatApis?.includes(definition.api)) return;
        streams = compatible;
      }
      const request = found.kind === "bound" ? { model: target.model, revision: found.revision } : {};
      const grant = await held.ref.authorize?.(request, budget);
      if (!grant || signal.aborted) return;
      const { headers, ...rest } = definition;
      const model = { ...rest, provider: provider.id };
      const models = createModels();
      models.setProvider({
        id: provider.id, name: provider.name, getModels: () => [model],
        stream: streams.stream, streamSimple: streams.streamSimple,
        auth: { apiKey: { name: provider.name, resolve: async () => ({
          ...grant, auth: { ...grant.auth, headers: mergeHeaders(headers, grant.auth.headers) },
        }) } },
      });
      return { models, model };
    }, signal);
  }

  return { preferences, resolve };
}

// Retry definition + authorization together, never a paid request.
async function bindModel<T>(bind: () => Promise<T>, signal: AbortSignal) {
  for (let attempt = 0; !signal.aborted; attempt++) {
    try {
      return await bind();
    } catch (error) {
      if (!(error instanceof PluginError)) throw error;
      if (error.code === "pi.providers.not-offered") return;
      if (error.code !== "pi.providers.stale" || attempt !== 0) throw error;
    }
  }
}
