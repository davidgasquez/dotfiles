import { admin, bool, union, nul, method, Session, SessionId, str, obj, oneOf, plugin } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";

export const agyPlugin = plugin("david.antigravity");
export const messages = agyPlugin.messages({ en: {
  title: "Antigravity",
  checking: "Checking agy models…",
  ready: "Using the Antigravity CLI on this device. Roam shares active instructions, project guidance and skill listings with Antigravity.",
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

// A prompt belongs to the person whose input started the current turn. No persistent approvals.
export const Question = union([obj({ id: str(), title: str(), detail: str() }), nul()]);
export const Answer = obj({ id: str(), allow: bool() });
export const Approval = agyPlugin.remote("approval", {
  version: 1, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }),
  admission: obj({}), state: { question: Question }, methods: { answer: method(Answer) },
  ticks: { configure: { gives: ["question", "answer"] } },
});
