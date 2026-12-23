import { arr, method, obj, plugin, Server, Session, SessionId, unknown } from "@earendil-works/pi-roam/v1";
import { LocationOrNull, ModelChoiceOrNull } from "@earendil-works/pi-roam/v1/sessions";

export const duplicate = plugin("david.duplicate");
export const messages = duplicate.messages({ en: {
  duplicate: "Duplicate",
  busy: "Wait for Pi to finish before duplicating this session.",
  incomplete: "The new session was created, but the history transfer could not be confirmed. Check the copy before retrying.",
  large: "This conversation is too large to duplicate (64 MiB limit).",
} });

// The page can only name a source. It never supplies entries or chooses a destination.
export const Duplicates = duplicate.remote("duplicates", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: { make: method(obj({ session: SessionId }), SessionId) },
});

// Full Durable entries include private mention expansions. Only the server talks to this worker object.
const Entries = arr(unknown());
export const History = duplicate.remote("history", {
  version: 1, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: {
    snapshot: method(obj({}), obj({ model: ModelChoiceOrNull, location: LocationOrNull, entries: Entries })),
    seed: method(obj({ entries: Entries })),
  },
});
