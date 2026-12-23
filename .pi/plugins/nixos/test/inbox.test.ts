import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, type SessionId } from "@earendil-works/pi-roam/v1";
import { testPlugin } from "@earendil-works/pi-roam/v1/testing";
import {
  type HeldThing,
  KindTools,
  type SessionObjects,
  ThingHarnessParts,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { DashboardKind } from "../contract.ts";
import { PROJECT } from "../scope.ts";
import { group, resolve, suggest, suggestions, transition } from "../inbox.ts";
import type { Recommendation, Suggestion } from "../inbox-types.ts";

const source = "project-session" as SessionId;
const other = "another-session" as SessionId;
const finding: Suggestion = {
  title: "Check the Nix store",
  evidence: "Free space fell below 10%.",
  benefit: "Avoid running out of space during a rebuild.",
  action: "storage",
  priority: "high",
  risk: "medium",
};
const initial = suggest([], finding, source, 10, "first");

test("the worker exposes only recommendation tools and withholds them outside this project", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const worker = await testPlugin(root, { kind: "worker", session: source }, ctx);
  try {
    const tools = worker
      .contributions(KindTools)
      .flatMap(({ value }) => value)
      .find((entry) => entry.kind === DashboardKind.name);
    const part = worker
      .contributions(ThingHarnessParts)
      .flatMap(({ value }) => value)
      .find((entry) => entry.kind === DashboardKind.name)?.part;
    assert.ok(tools && part);
    const at = (parent: string) => ({ here: { info: { value: { parent } } } }) as SessionObjects;
    const held = [{ depth: 1, granted: new Set(["propose"]) }] as unknown as HeldThing[];
    assert.deepEqual(
      tools.tools(at(PROJECT)).map((tool) => tool.name),
      ["list", "suggest", "resolve"],
    );
    assert.equal(part(held, at(PROJECT)).kindTools, undefined);
    assert.equal(part([], at(PROJECT)).kindTools, "withheld");
    assert.equal(part([{ ...held[0]!, depth: 2 }], at(PROJECT)).kindTools, "withheld");
    assert.equal(part([{ ...held[0]!, granted: new Set<string>() }], at(PROJECT)).kindTools, "withheld");
    assert.equal(part(held, at("some-other-project")).kindTools, "withheld");
  } finally {
    await worker.close(ctx);
  }
});

test("same-session upsert normalizes titles and retains provenance", () => {
  const revised = suggest(
    initial,
    { ...finding, title: " check  THE Nix\nstore ", evidence: " 5% free " },
    source,
    20,
    "unused",
  );
  assert.equal(revised.length, 1);
  assert.deepEqual(revised[0], {
    ...initial[0],
    title: "check THE Nix store",
    evidence: "5% free",
    updated: 20,
  });
  assert.equal(initial[0]!.updated, 10);
  for (const key of ["title", "benefit", "evidence"]) {
    assert.throws(() => suggest(initial, { ...finding, [key]: " \t " }, source, 20, "unused"));
  }
});

test("an upsert preserves the server's target and rejects caller-supplied provenance", () => {
  const forged = { ...finding, target: "helix", session: other, status: "accepted" };
  const current = [{ ...initial[0]!, target: "tau" as const }];
  const [result] = suggest(current, forged, source, 20, "unused");
  assert.deepEqual(result, { ...current[0], updated: 20 });
});

test("matching titles in another session cannot overwrite a finding or resolve it by id", () => {
  const both = suggest(initial, { ...finding, risk: "low" }, other, 30, "second");
  assert.equal(both.length, 2);
  assert.deepEqual(both[1], initial[0]);
  for (const id of ["first", "unknown"]) {
    assert.throws(() => resolve(both, id, other, 40), /not found in this session/);
  }
  const done = resolve(both, "first", source, 40);
  assert.deepEqual(done[0], both[0]);
  assert.equal(done[1]!.status, "resolved");
  assert.deepEqual(resolve(done, "first", source, 50), done);
});

test("edits preserve a snooze; reads wake the item at the deadline", () => {
  for (const invalid of [19, 20, NaN, Infinity]) {
    assert.throws(() => transition(initial, "first", "snoozed", 20, invalid));
  }
  const snoozed = transition(initial, "first", "snoozed", 20, 100);
  const updated = suggest(snoozed, { ...finding, priority: "medium" }, source, 25, "ignored");
  assert.equal(updated[0]!.status, "snoozed");
  assert.deepEqual(suggestions(updated, 99), updated);
  assert.deepEqual(suggestions(updated, 100)[0], {
    ...updated[0],
    updated: 100,
    status: "suggested",
    snoozedUntil: 0,
  });
  assert.equal(transition(updated, "first", "accepted", 80)[0]!.snoozedUntil, 0);
});

test("an agent cannot rewrite accepted work or reopen closed findings", () => {
  for (const status of ["accepted", "running", "dismissed", "resolved"] as const) {
    const decided = transition(initial, "first", status, 20);
    assert.throws(() => suggest(decided, { ...finding, action: "update" }, source, 30, "ignored"), /owner/);
    if (status === "dismissed") assert.throws(() => resolve(decided, "first", source, 30));
    const reopened = transition(decided, "first", "suggested", 30);
    assert.equal(suggest(reopened, finding, source, 40, "ignored")[0]!.id, "first");
  }
  assert.throws(() => transition(initial, "unknown", "dismissed", 20));
});

test("limits bound growth, preserve all open items, and allow edits when full", () => {
  const items: Recommendation[] = Array.from({ length: 100 }, (_, i) => ({
    ...initial[0]!,
    id: `${i}`,
    title: `Title ${i}`,
    session: `session-${Math.floor(i / 20)}` as SessionId,
  }));
  assert.throws(() => suggest(items, finding, source, 20, "new"), /full/);
  assert.throws(() => suggest(items.slice(0, 20), finding, items[0]!.session, 20, "new"), /20 open/);
  const updated = suggest(items, { ...finding, title: "Title 1" }, items[1]!.session, 30, "unused");
  assert.equal(updated.length, 100);
  assert.equal(updated[0]!.id, "1");
  const older = transition(items, "13", "resolved", 40);
  const newer = transition(older, "12", "dismissed", 50);
  const added = suggest(newer, finding, source, 60, "new");
  assert.equal(added.length, 100);
  assert.equal(added[0]!.id, "new");
  assert(!added.some((item) => item.id === "13"));
  assert(added.some((item) => item.id === "12"));
});

test("local observations age out of attention on reboot, without pretending to resolve them", () => {
  const local = { ...initial[0]!, action: "health" as const };
  assert.equal(group(local, 10), "Open");
  assert.equal(group(local, 11), "Earlier");
  assert.equal(group({ ...local, action: "performance" }, 11), "Earlier");
  assert.equal(group({ ...local, target: "tau" }, 11), "Open");
  assert.equal(group({ ...local, status: "accepted" }, 11), "Open");
  assert.equal(group(initial[0]!, 11), "Open");
  assert.equal(group(transition([local], local.id, "suggested", 12)[0]!, 11), "Open");
  const later = transition([local], local.id, "snoozed", 12, 30);
  assert.equal(group(later[0]!, 14), "Snoozed");
  assert.equal(group(suggestions(later, 31)[0]!, 14), "Open");
});
