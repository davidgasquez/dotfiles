import { arr, int, method, obj, plugin, Session, SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SendPart } from "@earendil-works/pi-roam/v1/sessions";

export const edit = plugin("david.edit-message");
export const Edits = edit.remote("edits", {
  version: 3,
  params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: {
    rewind: method(obj({ entry: int({ min: 1 }) }), obj({ conversation: ConversationKey, parts: arr(SendPart) })),
  },
  ticks: { send: {}, configure: { gives: ["rewind"] } },
});
