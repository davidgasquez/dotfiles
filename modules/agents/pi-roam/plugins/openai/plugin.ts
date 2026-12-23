import { bool, method, nul, obj, plugin, Session, SessionId, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ProviderId } from "@earendil-works/pi-roam/v1/providers";

export const openai = plugin("david.openai");
export const ASTRA = "gpt-6.3-astra";
const targetFields = { conversation: ConversationKey, provider: ProviderId };
export const Target = obj(targetFields);
export const Choice = union([obj({ ...targetFields, enabled: bool() }), nul()]);
export const Mode = openai.remote("mode", {
  version: 1, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { choice: Choice },
  methods: { set: method(obj({ target: Target, enabled: bool() })) },
  ticks: { read: { gives: ["choice"] }, configure: { gives: ["set"] } },
});
