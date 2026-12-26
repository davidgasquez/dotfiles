import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { empty } from "../counts.ts";
import { Status } from "../plugin.ts";

it("only backend failures log, once across repeated polls, and still reject", async t => {
  const context = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [join(import.meta.dirname, "../../project-icons"), join(import.meta.dirname, "..")] }, context);
  t.after(() => server.close(BACKGROUND_CONTEXT));
  const me = await owner(server, context);
  const folder = join(server.home, "not-a-repository");
  await mkdir(folder);
  const { workspace } = await server.host.root(async ctx => {
    const things = await ctx.get(Things, {});
    return makeWorkspace(things, Project, {
      workspace: await things.pi({}, ctx), name: "Example", by: { kind: "person", person: me.person }, input: { folder },
    }, ctx);
  }, context);
  const client = await server.client(me, context);
  await client.root(async ctx => {
    const status = await ctx.get(Status, { workspace });
    const stderr = t.mock.method(process.stderr, "write");
    const logs = () => stderr.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("david.git-status:"));
    assert.deepEqual(await status.read({}, ctx), empty);
    execFileSync("git", ["init", "-q"], { cwd: folder });
    assert.deepEqual(await status.read({}, ctx), empty);
    assert.deepEqual(logs(), []);

    await writeFile(join(folder, ".git/index"), "broken");
    await assert.rejects(status.read({}, ctx));
    await assert.rejects(status.read({}, ctx));
    assert.equal(logs().length, 1);
    assert.match(logs()[0]!, /^david\.git-status: task=read_status outcome=error ms=\d+\n$/);
    await rm(folder, { recursive: true });
    assert.deepEqual(await status.read({}, ctx), empty);
  }, context);
});
