import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx, PluginError, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Channel } from "../channel.ts";

test("one helper per connection; abort and transport loss require explicit reconnect", async t => {
  const dir = await mkdtemp(join(tmpdir(), "roam-chrome-ipc-"));
  const script = join(dir, "helper.mjs");
  const marker = join(dir, "closed");
  await writeFile(script, `
    import { writeFileSync } from 'node:fs';
    process.on('disconnect', () => setTimeout(() => writeFileSync(${JSON.stringify(marker)}, String(process.pid)), 40));
    process.on('message', ({op}) => {
      if (op === 'connect') process.send({result:[{page:String(process.pid),title:'',url:'about:blank'}]});
      if (op === 'act') process.exit(0);
    });
  `);
  const channel = new Channel(script);
  t.after(async () => { await channel.close(); await rm(dir, { recursive: true, force: true }); });
  const pages = await channel.call("connect", {}, ctx);
  assert.deepEqual(await channel.call("connect", {}, ctx), pages);
  const stop = new AbortController();
  const pending = channel.call("inspect", {}, withAbortSignal(stop.signal, ctx));
  await assert.rejects(channel.call("connect", {}, ctx), error => error instanceof PluginError && error.code === "david.browser.busy");
  stop.abort(new Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
  assert.equal(await readFile(marker, "utf8"), pages[0]!.page);
  await assert.rejects(channel.call("act", {}, ctx), /disconnected/);
  assert.notDeepEqual(await channel.call("connect", {}, ctx), pages);
  await assert.rejects(channel.call("act", {}, ctx), /disconnected/);
  await assert.rejects(channel.call("inspect", {}, ctx), /disconnected/);
});

test("idle and closing errors are handled, a failed close is not sticky, and reconnect waits for cleanup", async t => {
  const dir = await mkdtemp(join(tmpdir(), "roam-chrome-ipc-"));
  const script = join(dir, "helper.mjs");
  await writeFile(script, `
    process.on('message', () => process.send({result:[]}));
    process.on('disconnect', () => setTimeout(() => process.exit(1), 80));
  `);
  const channel = new Channel(script);
  t.after(async () => { await channel.close(); await rm(dir, { recursive: true, force: true }); });
  const child = () => Reflect.get(channel, "child") as ChildProcess;
  await channel.call("connect", {}, ctx);
  const first = child();
  first.emit("error", new Error("idle"));
  const closing = channel.close();
  first.emit("error", new Error("closing"));
  assert.equal(await closing, false);
  assert.equal(await channel.close(), true);
  await channel.call("connect", {}, ctx);
  const second = child();
  second.disconnect();
  await channel.call("connect", {}, ctx);
  assert.equal(second.exitCode, 1);
  first.emit("error", new Error("late"));
  assert.equal(channel.connected, true);
  assert.notEqual(child(), second);
});
