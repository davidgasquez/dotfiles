import assert from "node:assert/strict";
import { test } from "node:test";
import { cached } from "../samples.ts";

test("polls join a manual refresh instead of republishing the cached alert", async () => {
  let count = 0;
  const read = cached(async () => ({ at: Date.now() - 3_000, failed: ++count === 1 }), 14_500);
  assert.equal((await read(false)).failed, true);
  assert.equal((await read(false)).failed, true);
  const responses = await Promise.all([read(true), read(false)]);
  assert.deepEqual(
    responses.map((r) => r.failed),
    [false, false],
  );
  assert.equal(count, 2);
});
test("failed collection and backwards clock jumps do not block resampling", async () => {
  let count = 0;
  const read = cached(async () => {
    if (++count === 2) throw Error("unavailable");
    return { at: Date.now() + 60_000, count };
  }, 14_500);
  assert.equal((await read(false)).count, 1);
  await assert.rejects(read(false), /unavailable/);
  assert.equal((await read(false)).count, 3);
});
