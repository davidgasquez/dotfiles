import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { LABEL_MAX } from "@earendil-works/pi-roam/v1/mentions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { copySession } from "../copy.ts";
import { step } from "../step.ts";

it("steps from a selected child thing, wraps, and starts at either end without selection", () => {
  const clicks: number[] = [];
  const rows = [0, 1, 2].map(i => ({
    closest: () => i, scrollIntoView() {}, click() { clicks.push(i); },
  }));
  let selected: number | undefined = 1;
  const rail = {
    querySelectorAll: () => rows,
    querySelector: () => selected === undefined ? null : { closest: () => selected },
  };
  const marker = { closest: () => rail } as unknown as HTMLElement;
  step(marker, 1);
  step(marker, -1);
  selected = 2;
  step(marker, 1);
  selected = undefined;
  step(marker, 1);
  step(marker, -1);
  assert.deepEqual(clicks, [2, 0, 0, 0, 2]);
});

it("copies the same bounded single-line label as a mention and plain text, or reports a refused copy", async t => {
  const row = {
    kind: "workspace", workspaceKind: SessionWorkspace.name, workspace: ids.session("session"),
    name: "  Long\n   title\t" + "🐈".repeat(LABEL_MAX), presence: { kind: "present" },
  } as unknown as RailRow;
  const values = new Map<string, string>();
  const window = new EventTarget();
  const document = { execCommand() {
    window.dispatchEvent(Object.assign(new Event("copy"), { clipboardData: { setData: values.set.bind(values) } }));
    return true;
  }};
  Object.assign(globalThis, { window, document, location: { origin: "https://example.test" } });
  t.after(() => {
    for (const key of ["window", "document", "location"]) Reflect.deleteProperty(globalThis, key);
  });
  const copy = () => copySession.run(row, BACKGROUND_CONTEXT, { open() {} });
  await copy();
  const label = values.get("text/plain")!.slice(1);
  assert.ok(label.startsWith("Long title 🐈") && label.length <= LABEL_MAX && label.isWellFormed());
  const [part] = JSON.parse(values.get("application/x-pi-mention-parts+json")!).parts;
  assert.equal(part.label, label);
  assert.equal(part.subject.session, row.workspace);
  document.execCommand = () => false;
  await assert.rejects(copy(), /Could not copy/);
});
