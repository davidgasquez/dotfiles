import { int, obj, oneOf, opt, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ACTIONS } from "./actions-types.ts";

const level = oneOf("low", "medium", "high");
const fields = {
  title: str({ min: 1, max: 120 }),
  evidence: str({ min: 1, max: 800 }),
  benefit: str({ min: 1, max: 300 }),
  action: oneOf(...ACTIONS),
  priority: level,
  risk: level,
};

// A session can supply the finding, never its identity or the owner's decision.
export const Suggestion = obj(fields);
export type Suggestion = Static<typeof Suggestion>;

export const Recommendation = obj({
  ...fields,
  id: str({ min: 1, max: 128 }),
  session: SessionId,
  target: opt(oneOf("helix", "zephyr", "tau")),
  created: int(),
  updated: int(),
  status: oneOf("suggested", "accepted", "running", "resolved", "snoozed", "dismissed"),
  snoozedUntil: int(),
});
export type Recommendation = Static<typeof Recommendation>;
