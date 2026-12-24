import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, sessionOf, until, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { CodemodeKind } from "@earendil-works/pi-roam/v1/harness";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, testServer, BROWSER_SKIP, openPage, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { AntigravityModels } from "../plugin.ts";

test("stock Roam worker sends personal inputs, auto-approves tools and resumes past blocking CompactionTask", async t => {
  const dir = await mkdtemp(join(tmpdir(), "roam-agy-"));
  const env = process.env.PATH;
  t.after(async () => { process.env.PATH = env; await rm(dir, { recursive: true, force: true }); });
  const cli = await readFile(new URL("./fake-agy.mjs", import.meta.url), "utf8");
  await writeFile(join(dir, "agy"), `#!${process.execPath}\n${cli}`, { mode: 0o700 });
  await writeFile(join(dir, "saved"), "ready");
  await writeFile(join(dir, "concurrent"), "");
  await writeFile(join(dir, "high-context"), "");
  process.env.PATH = `${dir}:${env}`;
  const ctx = withAbortSignal(AbortSignal.timeout(45000), BACKGROUND_CONTEXT);
  const options = { plugins: [join(import.meta.dirname, "..")], idleMs: 30000 };
  const page = BROWSER_SKIP ? null : await openPage({ ...options, viewport: DESKTOP, as: owner }, ctx);
  const server = page?.server ?? await testServer(options, ctx);
  t.after(() => page ? page.close(BACKGROUND_CONTEXT) : server.close(BACKGROUND_CONTEXT));
  const me = page?.as ?? await owner(server, ctx);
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
    for (const [i, text] of ["hello", "continue"].entries()) {
      if (i) {
        await code.switchCodemode!({ on: false }, root);
        await instructions.set!({ text: "Use CYPRESS." }, root);
      }
      if (page) {
        await page.browser.type("[data-composer] [contenteditable=true]", text);
        await page.browser.enter();
      } else {
        await control.send({ text, requestId: uuidv7(), author: { ...by, name: "David" } }, root);
      }
      for (;;) {
        const result = await control.answer({ entries: 10 }, root);
        if (result.state === "idle" && result.answers.length > i) {
          assert.equal(result.answers.length, i + 1);
          assert.equal(result.answers.at(-1)?.text, "Hello!");
          if (page) {
            // $0.01730895 per turn, summed before rounding. Check Roam's actual composer.
            const price = i ? "$0.03" : "$0.02";
            await page.browser.wait(`document.querySelector('[data-main-foot] [data-figure="cost"]')?.textContent.includes('${price}')`);
          }
          break;
        }
        await delay(30, undefined, { signal: ctx.abortSignal });
      }
    }
  }, ctx);
  const frames = (await readFile(join(dir, "frames"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const prompts = frames.filter(f => f.method === "session/prompt");
  assert.deepEqual(prompts.map(f => f.params.prompt[0].text), ["hello", "continue"]);
  const starts = frames.filter(f => f.method === "session/new" || f.method === "session/resume");
  assert.deepEqual(starts.map(f => f.method), ["session/new", "session/resume"]);
  for (const [i, { params }] of starts.entries()) {
    const prompt = params._meta.antigravity.systemPrompt.append;
    assert.match(prompt, /<identity>/);
    assert.match(prompt, /<where>/);
    assert.match(prompt, /<machine>/);
    assert.match(prompt, /<workspace_instructions>/);
    assert.match(prompt, i ? /Use CYPRESS\./ : /Use JUNIPER\./);
    assert.doesNotMatch(prompt, i ? /Use JUNIPER\./ : /Use CYPRESS\./);
    assert.doesNotMatch(prompt, /<codemode>|<senders>|<a2a>|Hello!|echo hello|Hidden sibling/);
    assert.equal(prompt.includes("pi__things__workspace"), i === 0);
    assert.match(prompt, /tool_search.*tool_call/);
    assert.deepEqual(params._meta.antigravity.eagerMcpServers, ["pi-roam"]);
    assert.deepEqual(params.mcpServers.map((s: { name: string }) => s.name), ["pi-roam"]);
    await assert.rejects(fetch(params.mcpServers[0].url)); // Closed, even on resume.
  }
  assert.notEqual(starts[0].params.mcpServers[0].headers[0].value, starts[1].params.mcpServers[0].headers[0].value);
  const probes = (await readFile(join(dir, "probes"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(probes, [
    { listed: true, names: ["Root", "Test"], invalid: true, forbidden: true },
    { listed: false, names: null, invalid: true, forbidden: true },
  ]);
  assert.deepEqual(frames.filter(f => f.result?.outcome).map(f => [f.id, f.result.outcome.optionId]), [
    [prompts[0].id, ":allow_once"], ["second", ":allow_once"],
    [prompts[1].id, ":allow_once"], ["second", ":allow_once"],
  ]);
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
  const ask = () => agent.streamSimple(model!, { messages: [message] }).result();
  assert.equal((await ask()).stopReason, "error");
  tickets.set(message, async () => {});
  assert.equal((await ask()).stopReason, "stop");
  assert.equal((await ask()).stopReason, "error");
  // A worker reload can cancel the dispatch while the caller's signal is still live.
  tickets.set(message, async () => AbortSignal.abort().throwIfAborted());
  const stopped = await ask();
  assert.equal(stopped.stopReason, "aborted");
  assert.equal(stopped.errorMessage, "Stopped");
});
