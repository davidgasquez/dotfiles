import { bool, lit, method, nul, obj, PersonId, Server, type Static, union } from "@earendil-works/pi-roam/v1";
import { MODEL_CHOICE_FIELDS, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { tldr } from "./plugin.ts";

// Resolve the default against the local accounts. Never bake a login ID into the plugin.
export const LUNA = "gpt-6-luna" as ModelId;
const { provider, model } = MODEL_CHOICE_FIELDS;
export const Config = obj({
  automatic: bool(),
  target: union([lit("luna"), obj({ provider, model }), nul()]),
  thinking: ThinkingLevel,
});
export type Config = Static<typeof Config>;
export const defaults: Config = { automatic: true, target: "luna", thinking: "off" };

export const Settings = tldr.remote("settings", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  state: { config: Config }, methods: { save: method(Config) },
});

export const Selection = tldr.remote("selection", {
  version: 1, params: { person: PersonId }, hostAddress: () => Server(), admission: obj({}),
  state: { config: Config },
});
