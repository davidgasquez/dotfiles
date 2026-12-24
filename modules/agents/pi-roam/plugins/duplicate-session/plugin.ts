import { arr, invalid, method, obj, opt, plugin, Server, Session, SessionId, unknown } from "@earendil-works/pi-roam/v1";
import { CompactionOrNull, LocationOrNull, ModelChoiceOrNull } from "@earendil-works/pi-roam/v1/sessions";

export const duplicate = plugin("david.duplicate");
const problems = {
  notSession: "Only sessions can be duplicated.",
  cannotCreate: "You can’t create a session here.",
  missingEntry: "A context entry is missing from this conversation.",
  unavailable: "This session is no longer available.",
  noConversation: "The main conversation is unavailable.",
  changed: "The session changed. Try duplicating it again.",
  notEmpty: "The new session is no longer empty.",
};
export const messages = duplicate.messages({ en: {
  ...problems,
  duplicate: "Duplicate",
  noRead: "You don’t have permission to read this conversation.",
  busy: "Wait for Pi to finish before duplicating this session.",
  incomplete: "The new session was created, but its settings or history may be incomplete. Check the copy before retrying.",
  large: "This conversation is too large to duplicate (64 MiB limit).",
} });

export function invalidCopy(problem: keyof typeof problems) {
  return invalid("args", problems[problem], { message: messages.message(problem) });
}

// The page can only name a source. It never supplies entries or chooses a destination.
export const Duplicates = duplicate.remote("duplicates", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: { make: method(obj({ session: SessionId }), SessionId) },
});

// Full Durable entries include private mention expansions. Only the server talks to this worker object.
const Entries = arr(unknown());
export const History = duplicate.remote("history", {
  version: 2, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: {
    snapshot: method(obj({}), obj({
      model: ModelChoiceOrNull, location: LocationOrNull, compaction: opt(CompactionOrNull), entries: Entries,
    })),
    seed: method(obj({ entries: Entries })),
  },
});
