import { method, nul, obj, PersonId, Server, type Static, union } from "@earendil-works/pi-roam/v1";
import { MODEL_CHOICE_FIELDS, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { next } from "./plugin.ts";

const { provider, model } = MODEL_CHOICE_FIELDS;
export const Config = obj({
  target: union([obj({ provider, model }), nul()]),
  thinking: ThinkingLevel,
});
export type Config = Static<typeof Config>;
export const defaults: Config = { target: null, thinking: "low" };

// The signed-in person's settings. The browser never supplies a person id.
export const Settings = next.remote("settings", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  state: { config: Config },
  methods: { save: method(Config) },
});

// A session worker can only read the selection; no credentials pass through here.
export const Selection = next.remote("selection", {
  version: 1, params: { person: PersonId }, hostAddress: () => Server(), admission: obj({}),
  state: { config: Config },
});
