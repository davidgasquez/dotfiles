import assert from "node:assert/strict";
import test from "node:test";
import { parseReference } from "../reference.ts";

const widget = "01234567-89ab-cdef-0123-456789abcdef";
test("references pin an exact version", () => {
  assert.deepEqual(parseReference("  " + widget + "@12\n"), {widget, version: 12});
});
test("rejects unpinned, malformed and multi-line references", () => {
  for (const code of [widget, "https://example.org", "<script>", widget + "@0", widget + "@latest",
    widget + "@-1", widget + "@1\n" + widget + "@2", widget + "@1.5", widget + "@1 trailing"]) {
    assert.equal(parseReference(code), undefined);
  }
});
