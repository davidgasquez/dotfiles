import {
  type Context, lit, method, obj, plugin, Server, str, union, unknown, WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ModelId, ModelProvider, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
  type AnyModel, createModels, isModelType, mergeHeaders, type WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { type Holding, interfaceSlot, type InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import type { ModelProviderRequests } from "@earendil-works/pi-roam/v1/worker/providers";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type Config, LUNA } from "./config.ts";

// pi.harness exposes models to running agent hooks but not to a page call on
// an idle session. Resolve just the current choice, as in Next Prompt.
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

function accounts(holding: Holding | null | undefined) {
  // Pi stores interface references under the contributing plugin folder, without their type tags.
  const slot = interfaceSlot(ModelProvider.name, "providers");
  return (holding?.things.get(slot) ?? []) as unknown as readonly InterfaceHeld<typeof ModelProvider>[];
}

export function resolveChoice(config: Config, chat: ModelChoice | null, holding: Holding | null | undefined): ModelChoice | undefined {
  const { target, thinking } = config;
  if (target !== "luna") {
    const choice = target ?? chat;
    return choice ? { ...choice, thinking } : undefined;
  }
  // A worker does not hold the model list. The definition call below verifies the exact model.
  const matches = accounts(holding).filter(row => row.granted.has("use") &&
    row.ref.info.value.providerType === "openai");
  if (matches.length === 1) return { provider: matches[0]!.thing, model: LUNA, thinking };
}

export async function selectedModel(
  target: ModelChoice, runtime: WorkerRuntime, holding: Holding | null | undefined,
  code: (kind: ModelProviderRequests["kind"]) => ModelProviderRequests | undefined,
  ctx: Context, signal: AbortSignal,
) {
  const held = accounts(holding).find(row => row.thing === target.provider);
  if (!held?.granted.has("use")) return;
  const loader = code(held.kind);
  if (!loader) return;
  const found = await runtime.host.root(async root => {
    const defs = await root.get(Definitions, { workspace: runtime.session });
    return defs.definition?.({ provider: target.provider, model: target.model }, root);
  }, ctx);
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
      const grant = await held.ref.authorize?.(request, ctx);
      if (!grant || signal.aborted) throw new Error("Model unavailable");
      return { ...grant, auth: { ...grant.auth, headers: mergeHeaders(headers, grant.auth.headers) } };
    } } },
  });
  return { models, model };
}
