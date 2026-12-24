import { bool, method, nul, obj, plugin, Session, SessionId, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ProviderId } from "@earendil-works/pi-roam/v1/providers";

export const openai = plugin("david.openai");
export const ASTRA = "gpt-6.3-astra";
export const Target = obj({ conversation: ConversationKey, provider: ProviderId });
export const Setting = obj({ target: Target, enabled: bool() });
export const Choice = union([Setting, nul()]);
export const Mode = openai.remote("mode", {
  version: 2, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { choice: Choice },
  methods: { set: method(Setting) },
  ticks: { read: { gives: ["choice"] }, configure: { gives: ["set"] } },
});

export const messages = openai.messages({ en: {
  enable: "Persistent reasoning…", disable: "Disable persistent reasoning", search: "Astra persistent thinking",
  label: "persistent", confirm: "Enable persistent reasoning?", accept: "Enable persistent",
  cost: "GPT-6.3 Astra can work for up to 24 hours per turn, which can substantially increase cost or plan usage. Choose a fixed thinking level to switch back. Subagents keep their own levels.",
  unavailable: "Cannot configure persistent reasoning for this session.",
  changed: "The new session's Astra provider changed.",
  stale: "Switch back to the original Astra conversation first.",
  busy: "Wait for the current turn to finish before changing persistent reasoning.",
} });
