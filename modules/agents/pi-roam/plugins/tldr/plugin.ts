import { bool, int, lit, method, nul, obj, oneOf, plugin, Session, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

export const tldr = plugin("david.tldr");
export const Ready = obj({ kind: lit("ready"), text: str({ min: 1, max: 800 }), partial: bool() });
export const Result = union([Ready, obj({ kind: oneOf("empty", "unavailable", "failed", "changed", "thinking") })]);
export type Result = Static<typeof Result>;

// Only the person a recap belongs to can see the live update. A new request costs tokens.
export const Summary = tldr.remote("recaps", {
  version: 1, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }),
  admission: obj({}), state: { latest: union([obj({ conversation: ConversationKey, turn: int(), result: Ready }), nul()]) },
  methods: { summarize: method(obj({ conversation: ConversationKey }), Result) },
  ticks: { send: { gives: ["summarize", "latest"] } },
});
