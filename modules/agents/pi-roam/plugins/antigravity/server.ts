import { execFile } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import {
  allow, constant, type Ctx, defineFacet, deny, epochNow, forbidden, invalid, type JsonValue, method, type Model,
  obj, type PersonId, PI_WORKSPACE, type PiRoamPrincipal, PluginError, type Static, unknown, until,
} from "@earendil-works/pi-roam/v1";
import {
  ModelId, type ModelProviderInfo, ModelsRefreshedAt, type ProviderTypeId,
} from "@earendil-works/pi-roam/v1/providers";
import { callerKey, OwnerAccess, RolePersons, serveRequestTypes, thingServer } from "@earendil-works/pi-roam/v1/server";
import { modelDefinition, ModelDefinitions, modelInfo, ModelRows, modelRows } from "@earendil-works/pi-roam/v1/server/providers";
import { agy } from "./cli.ts";
import { agyPlugin, AntigravityModels, Approval, CliStatus, messages, Owner } from "./plugin.ts";

const provider = "antigravity" as ProviderTypeId;
type AgyModel = Model<"antigravity-acp">;

// agy models prints effort variants, but ACP and Roam both select effort separately.
export function parseModels(output: string): AgyModel[] {
  type Effort = "low" | "medium" | "high" | "xhigh" | "max";
  const models = new Map<string, AgyModel>();
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const [slug, label, extra] = line.split("\t");
    const name = label?.trim();
    if (!slug || !/^[a-z0-9][a-z0-9._-]*$/.test(slug) || !name || extra !== undefined) continue;
    const variant = /^(.*)-(low|medium|high|xhigh|max)$/.exec(slug);
    const id = variant?.[1] ?? slug;
    const modelName = variant ? name.replace(/\s*\((low|medium|high|xhigh|max)\)$/i, "") : name;
    if (!modelName || !id) continue;
    const model: AgyModel = models.get(id) ?? {
      id, name: modelName, provider, api: "antigravity-acp", baseUrl: "acp://antigravity", input: ["text"],
      reasoning: false, contextWindow: id.startsWith("gemini-") ? 1_048_576 : 1_000_000, maxTokens: 64_000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    if (variant) {
      const effort = variant[2] as Effort;
      model.reasoning = true;
      model.thinkingLevelMap ??= { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null };
      model.thinkingLevelMap[effort] = effort;
    } else if (model.reasoning) model.name = name;
    models.set(id, model);
  }
  return [...models.values()];
}

function discover(signal: AbortSignal): Promise<AgyModel[] | "missing" | "signedOut" | "unavailable"> {
  let binary: string;
  try { binary = agy(); } catch { return Promise.resolve("missing"); }
  return new Promise(resolve => {
    // Never pass CLI diagnostics (potentially containing account details) to the page.
    execFile(binary, ["models"], { timeout: 20_000, signal }, (error, stdout, stderr) => {
      const models = error ? [] : parseModels(stdout);
      resolve(models.length ? models : /sign in|not signed in|authentication required/i.test(stdout + stderr) ? "signedOut" : "unavailable");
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
  version: 2, params: {},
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
  serveRequestTypes(self, [Approval]);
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
      if (signal.aborted || !Array.isArray(models)) {
        const status = Array.isArray(models) ? "unavailable" : models;
        // Preserve the last successful list and timestamp, but fail this particular refresh.
        if (!listing.value.models.length) listing.set({ status, models: [], refreshed: { kind: "never" } });
        return status;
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
          throw invalid("args", "Run agy", { message: messages.message("signedOut") });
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
