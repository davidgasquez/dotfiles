import {
  type Context, lit, method, obj, plugin, Server, str, union, unknown, withAbortSignal, WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ModelId, ModelProvider, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
  type AnyModel, createModels, isModelType, mergeHeaders, type WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { type Holding, interfaceSlot, type InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import type { ModelProviderRequests } from "@earendil-works/pi-roam/v1/worker/providers";
import type { Config } from "./config.ts";

// Roam 1.10 lazily loads just the chat models named by session settings. When a
// prediction model is not among them, ask for one definition, never change chat.
// Read-only wire mirror of pi.providers' WorkerDefinitions v1 (not re-exported
// on /worker/providers). The server checks the calling session's Use permission
// and current offer. An incompatible contract or stale revision fails closed.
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

export async function selectedModel(
  target: NonNullable<Config["target"]>, runtime: WorkerRuntime, holding: Holding | null | undefined,
  code: (kind: ModelProviderRequests["kind"]) => ModelProviderRequests | undefined,
  ctx: Context, signal: AbortSignal,
) {
  // Interface slots are keyed by the contributing Chord folder, not the manifest id.
  const slot = interfaceSlot(ModelProvider.name, "providers");
  const held = holding?.things.get(slot)?.find(h => h.thing === target.provider) as InterfaceHeld<typeof ModelProvider> | undefined;
  if (!held?.granted.has("use")) return;
  const loader = code(held.kind);
  if (!loader) return;
  const budget = withAbortSignal(signal, ctx);
  const found = await runtime.host.root(async root => {
    const defs = await root.get(Definitions, { workspace: runtime.session });
    return defs.definition?.(target, root);
  }, budget);
  if (!found || signal.aborted) return;
  const definition = found.definition as AnyModel;
  if (definition.id !== target.model || !isModelType(definition, "chat")) return;
  const provider = await loader.load();
  if (found.kind === "bound" && !provider.chatApis?.includes(definition.api) &&
      !provider.getModels().some(m => m.api === definition.api)) return;
  const { headers, ...rest } = definition;
  const model = { ...rest, provider: provider.id };
  // One short-lived pi-ai collection. The session's held provider authorizes
  // this exact request, including the definition revision for built-in accounts.
  const models = createModels();
  models.setProvider({
    id: provider.id, name: provider.name, getModels: () => [model],
    stream: provider.stream, streamSimple: provider.streamSimple,
    auth: { apiKey: { name: provider.name, resolve: async () => {
      const request = found.kind === "bound" ? { model: target.model, revision: found.revision } : {};
      const grant = await held.ref.authorize?.(request, budget);
      if (!grant || signal.aborted) return undefined;
      return { ...grant, auth: { ...grant.auth, headers: mergeHeaders(headers, grant.auth.headers) } };
    } } },
  });
  return { models, model };
}
