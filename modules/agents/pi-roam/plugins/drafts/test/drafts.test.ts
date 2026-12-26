import assert from "node:assert/strict";
import { it } from "node:test";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { draftKey, hasContent, preview, selectDraft } from "../drafts.ts";

const alpha = "alpha" as WorkspaceId;
const beta = "beta" as WorkspaceId;

it("adopts the old key once per project and gives New a separate draft", () => {
  const first = selectDraft([], alpha, "a", null, true);
  assert.equal(first.fresh, true);
  assert.equal(draftKey(first.draft), "start/alpha");
  const second = selectDraft([first.draft], alpha, "b", null, true);
  assert.equal(second.fresh, true);
  assert.notEqual(draftKey(first.draft), draftKey(second.draft));
  assert.equal(draftKey(selectDraft([], beta, "c", null).draft), "start/c");
  assert.equal(draftKey(selectDraft([], beta, "d", null).draft), "start/d");
});

it("retains the composer key across Where changes, Back, reload and explicit reopen", () => {
  const initial = selectDraft([], alpha, "a", null).draft;
  const moved = { ...initial, where: beta };
  const fresh = selectDraft([moved], alpha, "b", null).draft;
  const rows = [fresh, moved];
  assert.equal(draftKey(initial), draftKey(moved));
  assert.deepEqual(selectDraft(rows, alpha, "a", null), { draft: moved, fresh: false });
  assert.deepEqual(selectDraft(rows, beta, "c", "a"), { draft: moved, fresh: false });
  const stale = selectDraft(rows, alpha, "d", "missing");
  assert.equal(stale.fresh, true);
  assert.equal(stale.draft.id, "d");
});

it("ignores whitespace but includes chips, even a file with no accompanying text", () => {
  assert.equal(hasContent([]), false);
  assert.equal(hasContent(["  \t\n", " "]), false);
  const file = { kind: "upload", label: "plot.svg" };
  assert.equal(hasContent([file]), true);
  assert.equal(preview([file]), "plot.svg");
  assert.equal(preview([
    "  Ask \n", { kind: "mention", label: "Sam" }, " about ",
    { kind: "paste", label: "2 lines", text: "these\nresults" },
  ]), "Ask @Sam about these results");
});

it("bounds long previews without cutting an emoji in half", () => {
  const start = "a".repeat(119);
  assert.equal(preview([" ".repeat(200) + start + "💡 and more"]), start);
});
