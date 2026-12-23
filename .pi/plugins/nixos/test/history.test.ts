import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { activity, overview } from "../history.ts";

const run = {
  id: "test",
  action: "health",
  target: "helix",
  started: 10,
  recommendation: "r",
  session: "agent" as SessionId,
} as const;

test("distinguish launch lag, failed sends and missing sessions without waking agents", () => {
  assert.equal(activity([run], [], 11)[0].status, "starting");
  assert.equal(activity([run], [], 20_000)[0].status, "unavailable");
  assert.equal(activity([{ ...run, error: "send failed" }], [], 11)[0].status, "failed");
  assert.equal(activity([run], [{ row: run.session, attention: "failed", summary: null }], 11)[0].status, "failed");
});

test("show running activity without marking an idle agent's suggestion as resolved", () => {
  const item = {
    id: "r",
    session: run.session,
    created: 1,
    updated: 1,
    title: "Service",
    benefit: "Uptime",
    evidence: "Failed",
    action: "health",
    priority: "high",
    risk: "low",
    status: "accepted",
    snoozedUntil: 0,
  } as const;
  const book = { items: [item], runs: [run] };
  const facts = [{ row: run.session, attention: "working", summary: { answeredAt: 0 } }];
  assert.equal(overview(book, facts, 200).recommendations[0].status, "running");
  facts[0].attention = "none";
  facts[0].summary.answeredAt = 250;
  const snapshot = overview(book, facts, 300);
  assert.equal(snapshot.runs[0].status, "idle");
  assert.equal(snapshot.recommendations[0].status, "accepted");
});
