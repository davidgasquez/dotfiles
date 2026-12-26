import { admin, method, PersonId, Server, obj, oneOf, plugin, str } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";

export const agyPlugin = plugin("david.antigravity");
export const messages = agyPlugin.messages({ en: {
  title: "Antigravity",
  checking: "Checking agy models…",
  ready: "Ready · Sandboxed commands",
  blockedStatus: "Single owner required",
  unavailableStatus: "CLI unavailable",
  superseded: "A newer model refresh replaced this one.",
  notice: "Antigravity runs with its terminal sandbox and asks you about actions it hasn't approved. Pi tools run outside that sandbox. Only use trusted projects.",
  missing: "Install agy on This device and refresh models.",
  signedOut: "Run agy in a terminal on This device to sign in, then refresh models.",
  unavailable: "Could not list models. Check agy models in a terminal, then refresh.",
  blocked: "Antigravity requires the owner to be the only person with access to this Pi.",
  cache: "Antigravity manages its own prompt cache.",
} });

export const CliStatus = oneOf("checking", "ready", "unavailable", "blocked", "missing", "signedOut");
export const AntigravityModels = agyPlugin.thing("models", {
  implements: ModelProvider,
  version: 2,
  make: { atLeast: admin, for: "people" },
  input: obj({}),
  state: { cli: CliStatus },
  ticks: {},
});

// Delegated inputs have no person field. Resolve the sole owner on the server, never from a task's text.
export const Owner = agyPlugin.remote("owner", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: { require: method(obj({}), PersonId) },
});

export const Approval = agyPlugin.request("approval", {
  version: 1, title: "Antigravity permission", raisedBy: "agents", workerRaise: true,
  answeredBy: { atLeast: admin }, notice: false, lasts: 300_000,
  input: obj({ detail: str({ min: 1, max: 16_384 }) }), answer: obj({ choice: oneOf("Allow once", "Deny") }),
  describe: ({ detail }) => detail,
});

export type Step = { title: string; status: string; changes: string };
export const Steps = agyPlugin.entry<Step[]>("steps");
