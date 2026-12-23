import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Channel } from "../channel.ts";

test("one helper per connection; abort and transport loss require explicit reconnect", async t => {
  const dir = await mkdtemp(join(tmpdir(), "roam-chrome-ipc-"));
  const script = join(dir, "helper.mjs");
  await writeFile(script, `
    process.on('message', ({op}) => {
      if (op === 'connect') process.send({result:[{page:String(process.pid),title:'',url:'about:blank'}]});
      if (op === 'act') process.exit(0);
    });
  `);
  const channel = new Channel(script);
  t.after(async () => { channel.close(); await rm(dir, { recursive: true, force: true }); });
  const pages = await channel.call("connect", {}, ctx);
  assert.deepEqual(await channel.call("connect", {}, ctx), pages);
  const stop = new AbortController();
  const pending = channel.call("inspect", {}, withAbortSignal(stop.signal, ctx));
  await assert.rejects(channel.call("connect", {}, ctx), /busy/);
  stop.abort(new Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
  await assert.rejects(channel.call("act", {}, ctx), /disconnected/);
  assert.notDeepEqual(await channel.call("connect", {}, ctx), pages);
  await assert.rejects(channel.call("act", {}, ctx), /disconnected/);
  await assert.rejects(channel.call("inspect", {}, ctx), /disconnected/);
});
