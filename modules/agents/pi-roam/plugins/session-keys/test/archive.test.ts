import assert from "node:assert/strict";
import { it } from "node:test";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { archiveControl } from "../archive.ts";

const parent = { workspace: ids.workspace("project"), kind: Project.name, name: "Project", present: true, opensWith: null };
function session(name: string) {
  const workspace = ids.session(name);
  return {
    root: parent.workspace,
    path: [parent, { workspace, name, kind: SessionWorkspace.name, present: true, opensWith: null }],
    focus: { kind: "workspace", workspace } as const,
  };
}

it("gives siblings independent archive actions but keeps one action across panes of the same session", () => {
  const a = session("a");
  const b = session("b");
  const first = archiveControl(a, { kind: "main" });
  const second = archiveControl(b, { kind: "main" });
  assert.ok(first && second);
  assert.equal(first.props.parent, second.props.parent);
  assert.notEqual(first.key, second.key);
  for (const kind of ["side", "thing", "message"]) {
    assert.equal(archiveControl(a, { kind })?.key, first.key);
  }
});

it("allows an exact message at the Coding root, never its start screen or stale session paths", () => {
  const a = session("a");
  const root = { ...a, root: a.focus.workspace, focus: null };
  const message = { kind: "message", conversation: ROOT_CONVERSATION, entry: ids.entry(1) };
  assert.equal(archiveControl(root, message)?.props.session, a.focus.workspace);
  assert.equal(archiveControl({ ...a, focus: null }, message), null);
  for (const kind of ["main", "side", "thing"]) assert.equal(archiveControl(root, { kind }), null);
  for (const page of [a, root]) {
    for (const kind of ["settings", "inbox", "start"]) assert.equal(archiveControl(page, { kind }), null);
    assert.equal(archiveControl(page, undefined), null);
  }
});
