import { int, method, obj, oneOf, opt, plugin, Session, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";

export const delegates = plugin("david.delegates");
export const Submission = int({ min: 1 });
export const Wait = int({ min: 0, max: 20 });
export const Prompt = str({ min: 1, max: 100_000 });
export const Result = obj({
  submission: Submission,
  state: oneOf("working", "completed", "stopped", "failed"),
  answer: opt(str()),
});
export type Result = Static<typeof Result>;

// Only the server can cross this boundary. Clients cannot choose the author or read arbitrary entries.
export const Tasks = delegates.remote("tasks", {
  version: 1,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: {
    submit: method(obj({ name: str(), key: str(), text: Prompt }), int({ min: -1 })),
    inspect: method(obj({ submission: Submission, wait: Wait }), Result),
  },
});

export const MCP_PATH = delegates.route("mcp");
