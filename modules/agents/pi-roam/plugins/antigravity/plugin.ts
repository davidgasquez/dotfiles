import { admin, method, PersonId, Server, obj, oneOf, plugin } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";

export const agyPlugin = plugin("david.antigravity");
export const messages = agyPlugin.messages({ en: {
  title: "Antigravity",
  checking: "Checking agy models…",
  ready: "Ready · Full access",
  blockedStatus: "Single owner required",
  unavailableStatus: "CLI unavailable",
  superseded: "A newer model refresh replaced this one.",
  notice: "Antigravity automatically approves tool calls, including edits and shell commands, on this device. Use only in trusted folders. Composer costs are estimates at API rates, not subscription charges.",
  unavailable: "Run agy in a terminal on this device to sign in, then refresh models.",
  blocked: "Antigravity requires the owner to be the only person with access to this Pi.",
  cache: "Antigravity manages its own prompt cache.",
} });

export const CliStatus = oneOf("checking", "ready", "unavailable", "blocked");
export const AntigravityModels = agyPlugin.thing("models", {
  implements: ModelProvider,
  version: 1,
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
