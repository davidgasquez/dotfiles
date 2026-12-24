import assert from "node:assert/strict";
import { it } from "node:test";
import { thumbnail } from "../images.ts";

it("rejects short headers and large PNG dimensions before decoding", async () => {
  await assert.rejects(thumbnail(new Blob(["123"]), "logo.png"), /Invalid PNG/);
  const bytes = new Uint8Array(64);
  const view = new DataView(bytes.buffer);
  [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, 200000, 1].forEach((value, i) => view.setUint32(i*4, value));
  await assert.rejects(thumbnail(new Blob([bytes]), "logo.png"), /dimensions/);
  view.setUint32(16, 16);
  await assert.rejects(thumbnail(new Blob([bytes]), "logo.png"), /Truncated PNG/);
});
