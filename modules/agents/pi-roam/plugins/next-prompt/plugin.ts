import { int, method, obj, oneOf, plugin, Session, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";

// Keep the original plugin ID so existing model preferences and links survive.
export const next = plugin("david.next-prompt");

export const Offer = obj({
  turn: int(),
  state: oneOf("idle", "pending", "ready", "none", "timeout", "error"),
  text: str({ max: 100 }),
});
export type Offer = Static<typeof Offer>;

// Read-only snapshots plus dismissal. No page call can start a model request.
export const Prediction = next.remote("prediction", {
  version: 2,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { offer: Offer },
  methods: { dismiss: method(obj({ turn: int() })) },
  ticks: { send: { gives: ["offer", "dismiss"] } },
});

export const TitleResult = union([
  obj({ name: str({ min: 1, max: 200 }) }),
  obj({ problem: oneOf("empty", "no_answer", "model_unavailable", "provider_error", "invalid", "timeout", "changed") }),
]);
export type TitleResult = Static<typeof TitleResult>;

// A separate explicit, potentially billable request. Only the page performs the
// rename, with the caller's own workspace permissions.
export const Retitle = next.remote("retitle", {
  version: 2, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }),
  admission: obj({}), methods: { generate: method(obj({}), TitleResult) },
  ticks: { send: { gives: ["generate"] } },
});
