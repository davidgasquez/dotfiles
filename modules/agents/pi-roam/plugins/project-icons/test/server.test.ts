import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { Icons } from "../plugin.ts";

it("rejects malformed icons and never overwrites an explicit reset on import", async t => {
  const context = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [join(import.meta.dirname, "..")] }, context);
  t.after(() => server.close(BACKGROUND_CONTEXT));
  const workspace = await server.host.root(async ctx => (await ctx.get(Things, {})).pi({}, ctx), context);
  const client = await server.client(await owner(server, context), context);
  await client.root(async ctx => {
    const icons = await ctx.get(Icons, { workspace });
    await assert.rejects(icons.save({ icon: "https://example.org", importing: false }, ctx), { code: "invalid" });
    await icons.save({ icon: null, importing: false }, ctx);
    await icons.save({ icon: "🚀", importing: true }, ctx);
    const choice = await icons.choice.watch(ctx);
    assert.deepEqual(choice.value, { chosen: true, icon: null });
    await choice.stop();
  }, context);
});
