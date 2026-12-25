import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, callerKeyOf, uuidv7, withAbortSignal, Workspace } from "@earendil-works/pi-roam/v1";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { ROOT_MAIN, SessionControl, SessionMention, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { builtInPlugin, ids, owner, TEST_MODEL_PROVIDER, testHarness, testModelProvider, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

test("native session mentions and paged reads work without Thread Memory; explicit None wins", async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(60000), BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, ctx);
  let reader;
  try {
    reader = await testHarness(server, { plugins: [builtInPlugin("context")] }, ctx);
    const party = { kind: "agent", session: reader.session };
    const me = await owner(server, ctx);
    const client = await server.client(me, ctx);
    await server.host.root(async root => {
      const things = await root.get(Things, {});
      const workspace = await things.pi({}, root);
      const provider = await testModelProvider(server, { by: me, workspace, script: ["Test answer"] }, ctx);
      const model = { provider, model: ids.model("faux-thinking"), thinking: "high" };
      const { workspace: session } = await makeWorkspace(things, SessionWorkspace, {
        workspace, name: "Private", by: { kind: "person", person: me.person }, input: { model, shared: false },
      }, root);
      const access = await root.get(SessionAccess, { session, callerKey: callerKeyOf(party) });
      assert.deepEqual(access.answer.value?.ticks, ["read"]);
      const control = await root.get(SessionControl, { session });
      await control.send({ text: "Test question", requestId: uuidv7(), author: me }, root);
      while (!(await control.answer({ entries: 50 }, root)).answers.length)
        await delay(30, undefined, { signal: ctx.abortSignal });

      // Check the reverse mention from the real session's composer, then read from the test agent.
      await client.root(async user => {
        const composer = await user.get(Mentions, { session, conversation: ROOT_MAIN });
        const mentions = [{ type: SessionMention.name, subject: { session: reader.session } }];
        assert.deepEqual(await composer.check({ mentions }, user), ["readable"]);
      }, ctx);
      const code = `const args = { session: "${session}", mode: "range", limit: 2 };
        let page = await tools.pi__context__tools__read({ ...args, from: 1 });
        text(page.entries);
        while (page.next) {
          page = await tools.pi__context__tools__read({ ...args, cursor: page.next });
          text(page.entries);
        }`;
      async function read() {
        reader.respond([fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
          fauxAssistantMessage([fauxText("Done")])]);
        await reader.ask("Read", ctx);
        return reader.results().at(-1).text;
      }
      assert.match(await read(), /Test question.*Test answer/s);
      await client.root(async user => (await user.get(Workspace, { workspace: session })).setRole({ party, role: "none" }, user), ctx);
      assert.match(await read(), /no transcript access/);
    }, ctx);
  } finally {
    await reader?.close(BACKGROUND_CONTEXT);
    await server.close(BACKGROUND_CONTEXT);
  }
});
