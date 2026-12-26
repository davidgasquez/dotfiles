import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeAgy } from "./fixture.ts";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, Request, RequestInbox, sessionOf, until, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { CodemodeKind } from "@earendil-works/pi-roam/v1/harness";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, person, testServer, BROWSER_SKIP, openPage, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { AntigravityModels } from "../plugin.ts";

test("stock Roam worker sends personal inputs, asks for one-shot permission and resumes past blocking CompactionTask", async t => {
  const { log } = fakeAgy(t, "saved", "concurrent", "high-context");
  const ctx = withAbortSignal(AbortSignal.timeout(45000), BACKGROUND_CONTEXT);
  const options = { plugins: [join(import.meta.dirname, "..")], idleMs: 30000 };
  const page = BROWSER_SKIP ? null : await openPage({ ...options, viewport: DESKTOP, as: owner }, ctx);
  const server = page?.server ?? await testServer(options, ctx);
  t.after(() => page ? page.close(BACKGROUND_CONTEXT) : server.close(BACKGROUND_CONTEXT));
  const me = page?.as ?? await owner(server, ctx);
  const client = await server.client(me, ctx);
  const by = { kind: "person", person: me.person } as const;
  await server.host.root(async root => {
    const things = await root.get(Things, {});
    const workspace = await things.pi({}, root);
    const { thing } = await makeThing(things, AntigravityModels, { by, workspace, name: "Antigravity", input: {} }, root);
    const ref = await root.get(AntigravityModels.contract, { workspace, thing });
    const status = await until(ref.cli, state => state !== "checking", root);
    assert.equal(status, "ready");
    assert.deepEqual((await until(ref.models, m => m.rows.length > 0, root)).rows.map(m => m.model), ["gemini-4-neon"]);
    const { workspace: place } = await makeWorkspace(things, SessionWorkspace, {
      by, workspace, name: "Test", input: { model: { provider: thing, model: ids.model("gemini-4-neon"), thinking: "high" } },
    }, root);
    // A sibling is visible to the person but not to this session's agent.
    await makeWorkspace(things, SessionWorkspace, { by, workspace, name: "Hidden sibling", input: {} }, root);
    const { thing: scripts } = await makeThing(things, CodemodeKind, {
      by, workspace: place, name: "Code mode", input: { enabled: true },
    }, root);
    const code = await root.get(CodemodeKind.contract, { workspace: place, thing: scripts });
    const { thing: note } = await makeThing(things, InstructionsKind, {
      by, workspace: place, name: "House rules", input: { text: "Use JUNIPER." },
    }, root);
    const instructions = await root.get(InstructionsKind.contract, { workspace: place, thing: note });
    const session = sessionOf(place);
    const control = await root.get(SessionControl, { session });
    if (page) {
      await page.open("/?app=pi.coding.app");
      const start = "[data-coding-start-composer]";
      await page.browser.click(`${start} [data-providers-model-trigger]`);
      await page.browser.click('[data-providers-model="gemini-4-neon"]');
      await page.browser.click(`${start} [data-providers-thinking]`);
      await page.browser.click('[data-providers-level="high"]');
      await page.browser.wait(`document.querySelector('${start} [data-providers-thinking]')?.textContent === 'high'`);
      await page.browser.click(`[data-coding-row="${place}"]`);
      await page.browser.wait(`document.querySelector('[data-main-foot] [data-providers-thinking]')?.textContent === 'high'`);
      await page.browser.wait(`document.querySelector('[data-main-foot] [data-providers-name]')?.textContent.includes('Test model')`);
    }
    for (const [i, text] of ["hello", "continue", "stop", "revoke"].entries()) {
      if (i === 1) {
        await code.switchCodemode!({ on: false }, root);
        await instructions.set!({ text: "Use CYPRESS." }, root);
      }
      if (page && i < 2) {
        await page.browser.type("[data-composer] [contenteditable=true]", text);
        await page.browser.enter();
      } else {
        await control.send({ text, requestId: uuidv7(), author: { ...by, name: "David" } }, root);
      }
      if (page && !i) await page.browser.wait(`document.body.innerText.includes("Allow once") &&
        document.body.innerText.includes("Deny") && document.body.innerText.includes("echo second") &&
        document.body.innerText.includes("Review command")`);
      await client.root(async user => {
        const inbox = await user.get(RequestInbox, {});
        const pending = async () => (await inbox.page({ closed: false, limit: 3 }, user)).rows;
        let rows = await pending();
        while (rows.length !== 2) {
          await delay(50, undefined, { signal: ctx.abortSignal });
          rows = await pending();
        }
        if (text === "stop") assert((await control.stop({}, root)).stopped);
        else if (text === "revoke") await person(server, { name: "Guest", in: [workspace] }, ctx);
        else for (const { request, input } of rows) {
          const ref = await user.get(Request, { request });
          assert.match(JSON.stringify(input), /echo (second|hello)/);
          const choice = JSON.stringify(input).includes("second") ? "Deny" : "Allow once";
          await ref.answer!({ answer: { choice } }, user);
        }
        while ((await pending()).length) await delay(50, undefined, { signal: ctx.abortSignal });
      }, ctx);
      for (;;) {
        const result = await control.answer({ entries: 10 }, root);
        if (result.state === "idle") {
          if (i >= 2) break;
          assert.equal(result.answers.length, i + 1);
          assert.equal(result.answers.at(-1)?.text, "Hello!");
          if (page) await page.browser.wait(`[...document.querySelectorAll("details")].some(d =>
            d.textContent.includes("Edit sample") && d.textContent.includes("- before") && d.textContent.includes("+ after"))`);
          break;
        }
        await delay(30, undefined, { signal: ctx.abortSignal });
      }
    }
  }, ctx);
  const frames = log();
  const prompts = frames.filter(f => f.method === "session/prompt");
  assert.deepEqual(prompts.map(f => f.params.prompt[0].text), ["hello", "continue", "stop", "revoke"]);
  assert.equal(frames.filter(f => f.method === "session/cancel").length, 2);
  const starts = frames.filter(f => f.method === "session/new" || f.method === "session/resume");
  assert.deepEqual(starts.map(f => f.method), ["session/new", "session/resume", "session/resume", "session/resume"]);
  for (const [i, { params }] of starts.entries()) {
    const prompt = params._meta.antigravity.systemPrompt.append;
    assert.match(prompt, /<identity>/);
    assert.match(prompt, /<where>/);
    assert.match(prompt, /<machine>/);
    assert.match(prompt, /<workspace_instructions>/);
    assert.match(prompt, i ? /Use CYPRESS\./ : /Use JUNIPER\./);
    assert.doesNotMatch(prompt, i ? /Use JUNIPER\./ : /Use CYPRESS\./);
    assert.doesNotMatch(prompt, /<codemode>|<senders>|<a2a>|Hello!|echo hello|Hidden sibling/);
    assert.doesNotMatch(prompt, /tool_search|tool_call/);
    assert.equal(params._meta.antigravity.eagerMcpServers, undefined);
    for (const server of params.mcpServers) await assert.rejects(fetch(server.url));
  }
  assert.equal(starts[0].params.mcpServers[0].name, "pi-roam");
  assert.notEqual(starts[0].params.mcpServers[0].headers[0].value, starts[1].params.mcpServers[0]?.headers[0].value);
  const probes = log("probes");
  assert.deepEqual(probes.slice(0, 2), [
    { listed: true, names: ["Root", "Test"], invalid: true, forbidden: true },
    { listed: false, names: null, invalid: true, forbidden: true },
  ]);
  const answers = frames.filter(f => f.result?.outcome);
  assert.equal(answers.length, 4);
  for (const { id, result } of answers) assert.equal(result.outcome.optionId, id === "second" ? ":reject_once" : ":allow_once");
  assert.deepEqual(server.errors, []);
  if (page) assert.deepEqual(page.browser.errors, []);
});

test("the provider refuses background tasks and replay of a redeemed turn", async () => {
  const { provider } = await import("../stream.ts");
  const { parseModels } = await import("../server.ts");
  const [model] = parseModels("gemini-4-neon-high\tExample (High)");
  const message = { role: "user" as const, content: "<sender kind=\"person\">", timestamp: 1 };
  const tickets = new WeakMap();
  const { createModels } = await import("@earendil-works/pi-roam/v1/worker");
  const agent = createModels();
  agent.setProvider(provider(tickets));
  const ask = (onPayload?: (token: unknown) => unknown) => agent.streamSimple(model!, { messages: [message] }, { onPayload }).result();
  assert.equal((await ask()).stopReason, "error");
  let previous: unknown;
  assert.equal((await ask(token => { previous = token; tickets.set(token as object, async () => {}); return token; })).stopReason, "stop");
  assert.equal((await ask(() => previous)).stopReason, "error");
  const stopped = await ask(token => { tickets.set(token as object, async () => AbortSignal.abort().throwIfAborted()); return token; });
  assert.equal(stopped.stopReason, "aborted");
  assert.equal(stopped.errorMessage, "Stopped");
});
