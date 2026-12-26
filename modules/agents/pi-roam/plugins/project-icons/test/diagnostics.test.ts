import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { trackUpdate } from "../diagnostics.ts";

it("logs only one sanitized outcome per update and preserves results and failures", async t => {
  const write = t.mock.method(process.stderr, "write", () => true);
  const error = new Error("/private/icon.png");
  const cancelled = withAbortSignal(AbortSignal.abort(error), ctx);
  assert.equal(await trackUpdate("save_personal", ctx, async () => "🚀"), "🚀");
  for (const context of [ctx, cancelled]) {
    await assert.rejects(trackUpdate("set_shared", context, async () => { throw error; }), e => e === error);
  }
  assert.deepEqual(write.mock.calls.map(call => String(call.arguments[0]).replace(/ms=\d+\n$/, "ms=N")), [
    "david.project-icons: task=save_personal outcome=success ms=N",
    "david.project-icons: task=set_shared outcome=error ms=N",
    "david.project-icons: task=set_shared outcome=cancelled ms=N",
  ]);
});
