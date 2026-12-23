import {
  arr,
  type Ctx,
  defineFacet,
  forbidden,
  obj,
  type PiRoamPrincipal,
  str,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
  answered,
  defineTool,
  inEffectAt,
  type SessionObjects,
  thingHarness,
  thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { DashboardKind } from "./contract.ts";
import { Recommendation, Suggestion } from "./inbox-types.ts";
import { PROJECT } from "./scope.ts";

// A dashboard may be hidden or its permissions revoked between discovery and the tool call.
async function inbox(here: SessionObjects["here"], ctx: Ctx<PiRoamPrincipal>) {
  if (here.info.value.parent !== PROJECT) throw forbidden("Not a NixOS project session.");
  const dashboard = await inEffectAt(here, undefined, DashboardKind, ctx);
  const granted = dashboard && withTicks(dashboard, "propose");
  if (!granted) throw forbidden("The NixOS recommendations inbox is unavailable in this session.");
  return granted;
}

export default defineFacet((_host, self) => {
  // Without a shaping part, thingTools would advertise the namespace in *every* project.
  thingHarness(self, DashboardKind, (things, { here }) =>
    here.info.value.parent === PROJECT && things.some((thing) => thing.depth === 1 && thing.granted.has("propose"))
      ? {}
      : { kindTools: "withheld" as const },
  );
  thingTools(self, DashboardKind, {
    description:
      "NixOS Control Center: leave evidence-backed recommendations for the owner, not commands or approvals.",
    instructions:
      "List before suggesting. Never publish secrets, private chat text or raw logs. These tools don't run maintenance.",
    tools: ({ here }) => [
      defineTool({
        name: "list",
        description: "Lists only this session's recommendations, including closed ones. Times in Unix milliseconds.",
        parameters: obj({}),
        structuredOutputSchema: obj({ items: arr(Recommendation) }),
        replay: "safe",
        execute: async (_input, _api, context) =>
          answered(await chord(async (ctx) => (await inbox(here, ctx)).suggestions({}, ctx), context)),
      }),
      defineTool({
        name: "suggest",
        description:
          "Propose a finding with a stable title, observed evidence, expected benefit and the relevant maintenance action. " +
          "Reuse the title to update this session's suggested or snoozed item without waking it. " +
          "Priority measures urgency; risk measures the potential impact of acting. Returns the saved recommendation.",
        parameters: Suggestion,
        structuredOutputSchema: Recommendation,
        execute: async (input, _api, context) =>
          answered(await chord(async (ctx) => (await inbox(here, ctx)).suggest(input, ctx), context)),
      }),
      defineTool({
        name: "resolve",
        description:
          "After verifying the issue is fixed, resolve this session's recommendation (`id` from list or suggest).",
        parameters: obj({ id: str({ min: 1, max: 128 }) }),
        structuredOutputSchema: Recommendation,
        execute: async (input, _api, context) =>
          answered(await chord(async (ctx) => (await inbox(here, ctx)).resolve(input, ctx), context)),
      }),
    ],
  });
});
