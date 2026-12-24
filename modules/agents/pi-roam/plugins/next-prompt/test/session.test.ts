import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { it } from "node:test";
import {
  BACKGROUND_CONTEXT,
  sessionOf,
  until,
  uuidv7,
  withAbortSignal,
  withTicks,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  ids,
  owner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";

it("replaces the first-message name on a real worker without an extra chat entry", async () => {
  const context = withAbortSignal(AbortSignal.timeout(60000), BACKGROUND_CONTEXT);
  const server = await testServer(
    { plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER], idleMs: 30000 },
    context,
  );
  try {
    const by = await owner(server, context);
    const workspace = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
    const title = "Safari Login Fix";
    const provider = await testModelProvider(server, { by, workspace, script: [title, "Second answer"] }, context);
    await server.host.root(async (ctx) => {
      const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
      const made = await makeWorkspace(
        await ctx.get(Things, {}),
        SessionWorkspace,
        {
          workspace,
          name: "New session",
          by: { kind: "person", person: by.person },
          input: { model, nameFromFirstMessage: true },
        },
        ctx,
      );
      const place = await ctx.get(Workspace, { workspace: made.workspace });
      const control = await ctx.get(SessionControl, { session: sessionOf(made.workspace) });
      await control.send(
        {
          text: "can you please fix the login page for Safari?",
          requestId: uuidv7(),
          author: { kind: "person", person: by.person, name: "Alice" },
        },
        ctx,
      );
      await until(place.info, (info) => info.name === title, withAbortSignal(AbortSignal.timeout(10000), ctx));
      const answers = async (count: number) => {
        for (;;) {
          const result = await control.answer({ entries: 20 }, ctx);
          if (result.state === "idle" && result.answers.length >= count) return result.answers.map((a) => a.text);
          await delay(25, undefined, { signal: context.abortSignal });
        }
      };
      assert.deepEqual(await answers(1), [title]);
      assert.equal(place.info.value.name, title);
      await withTicks(place, "rename")!.setName({ name: "My own name" }, ctx);
      await control.send(
        {
          text: "and on mobile?",
          requestId: uuidv7(),
          author: { kind: "person", person: by.person, name: "Alice" },
        },
        ctx,
      );
      assert.deepEqual(await answers(2), [title, "Second answer"]);
      assert.equal(place.info.value.name, "My own name");
      // A deliberately named session has no stand-in for Pi to replace.
      const fixed = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, {
        workspace, name: "Keep me", by: { kind: "person", person: by.person }, input: { model, nameFromFirstMessage: false },
      }, ctx);
      const fixedPlace = await ctx.get(Workspace, { workspace: fixed.workspace });
      const fixedControl = await ctx.get(SessionControl, { session: sessionOf(fixed.workspace) });
      await fixedControl.send({
        text: "Fix login", requestId: uuidv7(), author: { kind: "person", person: by.person, name: by.name },
      }, ctx);
      while (!(await fixedControl.answer({ entries: 5 }, ctx)).answers.length)
        await delay(25, undefined, { signal: context.abortSignal });
      await delay(3200);
      assert.equal(fixedPlace.info.value.name, "Keep me");
    }, context);
    assert.deepEqual(server.errors, []);
  } finally {
    if (server.errors.length) console.log(server.errors.slice(-3));
    await server.close(BACKGROUND_CONTEXT);
  }
});
