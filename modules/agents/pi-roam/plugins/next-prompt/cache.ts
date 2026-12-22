import {
  int, method, nul, obj, PersonId, Server, SessionId, type Static, str, union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { next } from "./plugin.ts";

// A worker may go idle before the person returns. Only a finished suggestion
// crosses that boundary, never the history, the draft or a request to predict.
const Ready = obj({
  main: ConversationKey, choice: ModelChoice, person: PersonId,
  turn: int(), text: str({ min: 1, max: 100 }),
});
export type Ready = Static<typeof Ready>;

export const Latest = next.remote("latest", {
  version: 1, params: {}, hostAddress: () => Server(),
  admission: obj({ session: SessionId }), state: {},
  methods: {
    read: method(obj({}), union([Ready, nul()])),
    put: method(Ready),
    forget: method(obj({ turn: int() })),
  },
});
