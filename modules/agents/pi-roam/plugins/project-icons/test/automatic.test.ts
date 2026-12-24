import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { discover } from "../automatic.ts";

it("keeps scanning after failed entries, downloads and listings, but honors cancellation", async () => {
  const tried: string[] = [];
  const files = {
    async complete({folder}: {folder: string}) {
      tried.push(folder);
      if (folder.endsWith("public")) throw Error("unreadable");
      return { folder, partial: true };
    },
    async entry({name}: {name: string}) {
      if (name === "favicon.svg") throw Error("gone");
      return { kind: "present", entry: { kind: name.includes(".") ? "file" : "directory", size: 12 } };
    },
    async download() { throw Error("denied"); },
  } as unknown as Parameters<typeof discover>[0];
  assert.equal(await discover(files, "/work", BACKGROUND_CONTEXT), null);
  assert.deepEqual(tried, ["/work", "/work/public", "/work/assets"]);
  await assert.rejects(discover(files, "/work", withAbortSignal(AbortSignal.abort(), BACKGROUND_CONTEXT)), {name: "AbortError"});
});
