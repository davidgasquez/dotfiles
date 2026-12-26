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
import { fauxAssistantMessage, ROOT_CONVERSATION_ID, UsageDoc } from "@earendil-works/pi-roam/v1/worker";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  builtInPlugin,
  ids,
  owner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
  testHarness,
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

it("counts a declined prediction once and skips a sign-off without calling the model", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(30000), BACKGROUND_CONTEXT);
  const plugin = import.meta.dirname + "/..";
  const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
  const h = await testHarness(server, { plugins: [plugin, builtInPlugin("providers"), builtInPlugin("mentions")] }, ctx);
  t.after(async () => {
    await h.close(BACKGROUND_CONTEXT);
    await server.close(BACKGROUND_CONTEXT);
  });
  const stderr = t.mock.method(process.stderr, "write");
  const { durable } = await h.harness(ctx);
  const output = async () => {
    const usage = await durable.snapshot(UsageDoc, ROOT_CONVERSATION_ID, ctx);
    return Object.values(usage?.models ?? {}).reduce((sum, u) => sum + u.output, 0);
  };
  // Faux counts one token per four output characters, rounded up per request.
  h.respond(["Done", "NONE", "You're welcome", "unwanted extra prediction"].map(text => fauxAssistantMessage(text)));
  await h.ask("fix it", ctx);
  for (let i = 0; i < 80 && await output() < 2; i++) await delay(50);
  assert.equal(await output(), 2);
  await h.ask("Thanks!", ctx);
  await delay(650);
  assert.equal(await output(), 6);
  const lines = stderr.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("david.next-prompt: task=suggest"));
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /^david\.next-prompt: task=suggest outcome=none ms=\d+\n$/);
  assert.match(lines[1]!, /^david\.next-prompt: task=suggest outcome=skipped ms=\d+\n$/);
  assert.deepEqual(h.errors, []);
});

it("logs only fixed outcomes and elapsed times, with no second title attempt on restart", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(30000), BACKGROUND_CONTEXT);
  const plugin = import.meta.dirname + "/..";
  const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
  const h = await testHarness(server, { plugins: [plugin, builtInPlugin("providers"), builtInPlugin("mentions")] }, ctx);
  t.after(async () => {
    await h.close(BACKGROUND_CONTEXT);
    await server.close(BACKGROUND_CONTEXT);
  });
  const stderr = t.mock.method(process.stderr, "write");
  const lines = () => stderr.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("david.next-prompt:"));
  // Match the harness's initial session name so Auto Title can replace it.
  h.respond(["Private Heading", "Private Heading", "check the private file"].map(text => fauxAssistantMessage(text)));
  await h.ask("Agent", ctx);
  for (let i = 0; i < 80 && lines().length < 2; i++) await delay(50);
  await h.restart(ctx);
  h.respond([fauxAssistantMessage("Done"), fauxAssistantMessage("", { stopReason: "error", errorMessage: "private error\nforged" })]);
  await h.ask("private follow-up", ctx);
  for (let i = 0; i < 80 && lines().length < 3; i++) await delay(50);
  const logged = lines().sort();
  assert.equal(logged.length, 3);
  assert.match(logged[0]!, /^david\.next-prompt: task=suggest outcome=provider_error ms=\d+\n$/);
  assert.match(logged[1]!, /^david\.next-prompt: task=suggest outcome=ready ms=\d+\n$/);
  assert.match(logged[2]!, /^david\.next-prompt: task=title outcome=success ms=\d+\n$/);
  assert.deepEqual(h.errors, []);
});

it("retries an invalid opening title once on the final answer even when the answer finishes first", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(30000), BACKGROUND_CONTEXT);
  const plugin = import.meta.dirname + "/..";
  const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
  const h = await testHarness(server, { plugins: [plugin, builtInPlugin("providers"), builtInPlugin("mentions")] }, ctx);
  t.after(async () => {
    await h.close(BACKGROUND_CONTEXT);
    await server.close(BACKGROUND_CONTEXT);
  });
  const stderr = t.mock.method(process.stderr, "write");
  const lines = () => stderr.mock.calls.map(call => String(call.arguments[0])).filter(line => line.includes("task=title"));
  h.respond(["This answer is too long to pass the title filter. ".repeat(2), "!!!", "Recover session title", "NONE"].map(text => fauxAssistantMessage(text)));
  await h.ask("Agent", ctx);
  for (let i = 0; i < 80 && lines().length < 2; i++) await delay(50);
  assert.equal(lines().length, 2);
  assert.match(lines()[0]!, /outcome=invalid/);
  assert.match(lines()[1]!, /outcome=success/);
  assert.deepEqual(h.errors, []);
});
