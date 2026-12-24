import assert from "node:assert/strict";
import { it } from "node:test";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pollDelay, pollStatus } from "../poll.ts";

it("only the closest project to the selected session polls every eight seconds", () => {
  const parent = ids.workspace("parent"), child = ids.workspace("child");
  const path = [
    { workspace: parent, kind: Project.name, name: "Parent", present: true, opensWith: null },
    { workspace: child, kind: Project.name, name: "Child", present: true, opensWith: null },
    { workspace: ids.session("session"), kind: SessionWorkspace.name, name: "Session", present: true, opensWith: null },
  ];
  assert.equal(pollDelay(path, child), 8000);
  assert.equal(pollDelay(path, parent), 60000);
  assert.equal(pollDelay([], parent), 60000);
});

it("coalesces focus during a scan, pauses while hidden and cancels queued work on cleanup", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  Object.assign(globalThis, { window, document });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  const stop = pollStatus(60000, () => { reads++; return gate.promise; });
  window.dispatchEvent(new Event("focus"));
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(reads, 1);
  gate.resolve();
  await gate.promise;
  t.mock.timers.tick(0);
  assert.equal(reads, 2);
  await gate.promise;
  t.mock.timers.tick(59999);
  assert.equal(reads, 2);
  document.hidden = true;
  t.mock.timers.tick(1);
  assert.equal(reads, 2);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(reads, 3);
  window.dispatchEvent(new Event("focus"));
  stop();
  await gate.promise;
  window.dispatchEvent(new Event("focus"));
  t.mock.timers.tick(60000);
  assert.equal(reads, 3);

  const slow = pollStatus(60000, async () => { reads++; }, false);
  t.mock.timers.tick(59999);
  assert.equal(reads, 3, "deprioritizing does not trigger a scan");
  t.mock.timers.tick(1);
  assert.equal(reads, 4);
  slow();
});
