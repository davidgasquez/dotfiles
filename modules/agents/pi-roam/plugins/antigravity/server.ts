import { execFile } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import {
  allow, constant, type Ctx, defineFacet, deny, epochNow, forbidden, invalid, type JsonValue, method, type Model,
  obj, type PersonId, PI_WORKSPACE, type PiRoamPrincipal, PluginError, type Static, unknown, until,
} from "@earendil-works/pi-roam/v1";
import {
  ModelId, type ModelProviderInfo, ModelsRefreshedAt, type ProviderTypeId,
} from "@earendil-works/pi-roam/v1/providers";
import { callerKey, OwnerAccess, RolePersons, thingServer } from "@earendil-works/pi-roam/v1/server";
import { modelDefinition, ModelDefinitions, modelInfo, ModelRows, modelRows } from "@earendil-works/pi-roam/v1/server/providers";
import { agyPlugin, AntigravityModels, CliStatus, messages, Owner } from "./plugin.ts";

const provider = "antigravity" as ProviderTypeId;
type AgyModel = Model<"antigravity-acp">;

// Standard API USD per million tokens, not the price of an Antigravity subscription.
// https://ai.google.dev/gemini-api/docs/pricing (implicit cache); https://platform.claude.com/docs/en/about-claude/pricing (5m writes).
// Orchestrators use their named base model as a proxy; never guess prices for new model IDs.
function rates(id: string): AgyModel["cost"] {
  switch (id) {
    case "gemini-pro-orchestrator-neon":
    case "gemini-4-neon": return { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 };
    case "gemini-pro-orchestrator":
    case "gemini-4-carbon": return { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 };
    case "gemini-helium":
    case "gemini-4-hydrogen": return { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 };
    case "claude-opus-5-5": return { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
    case "claude-sonnet-5-5": return { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
    default: return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  }
}

// agy models prints effort variants, but ACP and Roam both select effort separately.
export function parseModels(output: string): AgyModel[] {
  type Effort = "low" | "medium" | "high" | "xhigh";
  const groups = new Map<string, { label: string; slug: string; efforts: Set<Effort> }>();
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const [slug, label, extra] = line.split("\t");
    const name = label?.trim();
    if (!slug || !/^[a-z0-9][a-z0-9._-]*$/.test(slug) || !name || extra !== undefined) continue;
    const variant = /^(.*)-(low|medium|high|xhigh)$/.exec(slug);
    const id = variant?.[1] ?? slug;
    const modelName = variant ? name.replace(/\s*\((low|medium|high|xhigh)\)$/i, "") : name;
    if (!modelName || !id) continue;
    const group = groups.get(id) ?? { label: modelName, slug, efforts: new Set<Effort>() };
    // Prefer a base row's label, regardless of which variant was listed first.
    if (slug < group.slug) Object.assign(group, { label: modelName, slug });
    if (variant) group.efforts.add(variant[2] as Effort);
    groups.set(id, group);
  }
  return [...groups].map(([id, { label, efforts }]): AgyModel => {
    const levels: NonNullable<AgyModel["thinkingLevelMap"]> = {
      off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null,
    };
    for (const effort of efforts) levels[effort] = effort;
    return {
      id, name: label, provider, api: "antigravity-acp", baseUrl: "acp://antigravity", input: ["text"],
      reasoning: efforts.size > 0, ...(efforts.size > 0 && { thinkingLevelMap: levels }),
      contextWindow: id.startsWith("gemini-") ? 1_048_576 : 1_000_000, maxTokens: 64_000,
      cost: rates(id),
    };
  });
}

function discover(signal: AbortSignal): Promise<AgyModel[]> {
  return new Promise(resolve => {
    // Never pass CLI diagnostics (potentially containing account details) to the page.
    execFile("agy", ["models"], { timeout: 20_000, signal }, (error, stdout) => {
      resolve(error ? [] : parseModels(stdout));
    }).stdin?.end();
  });
}

// Use belongs to agents, not people. Check the whole Pi again on every authorization,
// including sessions and providers made before another person gained access.
async function requireOwner(ctx: Ctx<PiRoamPrincipal>, caller?: { kind: string; person?: PersonId }) {
  const roles = await ctx.get(RolePersons, { workspace: PI_WORKSPACE });
  const [sole] = roles.persons.value;
  if (sole && (!caller || (caller.kind === "person" && caller.person === sole))) {
    const access = await ctx.get(OwnerAccess, { callerKey: callerKey({ kind: "person", person: sole, name: "" }) });
    const current = roles.persons.value;
    if (access.owner.value && current.length === 1 && current[0] === sole) return sole;
  }
  throw forbidden("Antigravity requires a single owner", { message: messages.message("blocked") });
}

const Catalog = agyPlugin.local("catalog", {
  version: 1, params: {},
  members: {
    status: CliStatus, rows: ModelRows, refreshed: ModelsRefreshedAt,
    refresh: method(obj({})), definition: method(obj({ model: ModelId }), unknown()),
  },
});

type Listing = { status: Static<typeof CliStatus>; models: AgyModel[]; refreshed: ModelsRefreshedAt };

function requireReady(status: Listing["status"] | "superseded") {
  if (status !== "ready") throw new PluginError(agyPlugin.id(status), status, { message: messages.message(status) });
}

export default defineFacet((host, self) => {
  host.serve(Owner, () => ({ require: (_, ctx) => requireOwner(ctx) }), {
    admit: (_, caller) => constant(caller.kind === "worker" ? allow({}) : deny("Session worker required")),
  });
  host.serve(Catalog, (_params, self) => {
    const persons = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
    const listing = self.writable<Listing>({ status: "checking", models: [], refreshed: { kind: "never" } });
    let active: AbortController | undefined;
    function block() {
      active?.abort();
      active = undefined;
      listing.set({ status: "blocked", models: [], refreshed: { kind: "none" } });
      return "blocked" as const;
    }
    async function refresh(ctx: Ctx<PiRoamPrincipal>): Promise<Listing["status"] | "superseded"> {
      ctx.abortSignal?.throwIfAborted();
      if (persons.value.length !== 1) return block();
      active?.abort();
      const run = new AbortController();
      active = run;
      const signal = ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, run.signal]) : run.signal;
      if (listing.value.status === "blocked") listing.set({ status: "checking", models: [], refreshed: { kind: "never" } });
      const models = await discover(signal);
      if (run.signal.aborted) return "superseded";
      active = undefined;
      if (persons.value.length !== 1) return block();
      if (signal.aborted || !models.length) {
        // Preserve the last successful list and timestamp, but fail this particular refresh.
        if (!listing.value.models.length) listing.set({ status: "unavailable", models: [], refreshed: { kind: "never" } });
        return "unavailable";
      }
      listing.set({ status: "ready", models, refreshed: { kind: "refreshed", at: epochNow() } });
      return "ready";
    }
    // Chord serializes calls within one routine. Revoke independently of an in-flight startup scan.
    self.on(persons, () => { if (persons.value.length !== 1) block(); });
    self.on(persons, async (_, ctx) => { if (persons.value.length === 1) await refresh(ctx); });
    return {
      status: self.derive([listing], ([value]) => value.status),
      rows: modelRows(self, self.derive([listing], ([value]) => value.models.map(modelInfo))),
      refreshed: self.derive([listing], ([value]) => value.refreshed),
      refresh: async (_, ctx) => {
        const status = await refresh(ctx);
        ctx.abortSignal?.throwIfAborted();
        requireReady(status);
        return null;
      },
      definition: async ({ model }) => {
        const found = listing.value.models.find(({ id }) => id === model);
        return found ? modelDefinition(found) : null;
      },
    };
  });
  self.contribute(ModelDefinitions, [{
    kind: AntigravityModels.name,
    definition: async (_provider, model, ctx) => {
      const catalog = await ctx.get(Catalog, {});
      return (await catalog.definition({ model }, ctx) ?? undefined) as JsonValue | undefined;
    },
  }]);
  thingServer(host, AntigravityModels, {
    policy: { restrict: {} },
    making: async ({ by }, ctx) => { await requireOwner(ctx, by); },
    implement: ({ self, caller }) => {
      const catalog = self.get(Catalog, {});
      return {
        cli: self.derive([catalog.status], ([status]) => status),
        info: self.derive([catalog.status], ([status]): ModelProviderInfo => ({
          providerType: provider, providerName: "Antigravity", method: "oauth",
          status: status === "ready" ? "signedIn" : "signInAgain", catalog: { kind: "listed" },
        })),
        models: self.list("models", catalog.rows).value,
        modelsRefreshedAt: self.derive([catalog.refreshed], ([value]) => value),
        refreshModels: async (_, ctx) => {
          await requireOwner(ctx, caller);
          return catalog.refresh({}, ctx);
        },
        authorize: async (_, ctx) => {
          if (catalog.status.value === "checking") await until(catalog.status, status => status !== "checking", ctx);
          await requireOwner(ctx);
          requireReady(catalog.status.value);
          return { auth: { baseUrl: "acp://antigravity" }, source: "Antigravity CLI" };
        },
        signInAgain: async () => {
          throw invalid("args", "Run agy", { message: messages.message("unavailable") });
        },
        // Never replay a turn for cache warming.
        promptCache: constant({ retention: "short" as const, warm: false }),
        setPromptCache: async () => {
          throw invalid("args", "CLI managed", { message: messages.message("cache") });
        },
      };
    },
  });
});
