import { arr, int, method, obj, plugin, Session, SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SendPart } from "@earendil-works/pi-roam/v1/sessions";

export const edit = plugin("david.edit-message");
const entry = int({ min: 1 });
export const Edits = edit.remote("edits", {
  version: 1,
  params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: {
    original: method(obj({ entry }), obj({ parts: arr(SendPart), latest: entry })),
    fork: method(obj({ entry, latest: entry }), ConversationKey),
  },
  ticks: { configure: { gives: ["original", "fork"] } },
});
