import assert from "node:assert/strict";
import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, type Context, sessionOf, until, uuidv7, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, ids, openPage, owner, type PagePerson, PHONE, testServer, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { ASTRA, Mode } from "../plugin.ts";

// Installed only in a disposable copy of the test worker. Report the first actual
// serialized request back through the normal stream rather than trusting the picker.
async function mockResponses(_url: unknown, init: RequestInit) {
  const bytes = typeof init.body === "string" ? init.body : process.getBuiltinModule("node:zlib").zstdDecompressSync(init.body as Uint8Array);
  const body = JSON.parse(String(bytes));
  const reminders = body.input.filter((item: { role: string; content: string }) =>
    item.role === "developer" && typeof item.content === "string" && item.content.includes("<current_time_reminder>"));
  const persistent = body.reasoning?.effort === "disabled" && reminders.length === 1;
  const turn = 1 + body.input.filter((item: { role: string }) => item.role === "assistant").length;
  // Give the harness time to try a mode change while the request is in flight.
  await new Promise(resolve => setTimeout(resolve, 500));
  const text = body.service_tier !== "priority" ? "Not fast." : persistent ? "Persistent request received." :
    !reminders.length && body.reasoning?.effort === "high" ? "Fixed request received." : "Unexpected reasoning.";
  const output = [
    { type: "message", role: "assistant", id: `msg_${turn}`, phase: "final_answer", status: "completed",
      content: [{ type: "output_text", text, annotations: [] }] },
  ];
  const response = { id: `resp_${turn}`, status: "completed", output };
  const events = [{ type: "response.created", response },
    ...output.map((item, output_index) => ({ type: "response.output_item.done", item, output_index })),
    { type: "response.completed", response }];
  return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

async function mockPlugin(t: TestContext) {
  const plugin = await mkdtemp(join(tmpdir(), "openai-picker-"));
  t.after(() => rm(plugin, { recursive: true, force: true }));
  await cp(join(import.meta.dirname, ".."), plugin, { recursive: true, filter: path => !path.endsWith("/node_modules") });
  await appendFile(join(plugin, "worker.ts"), `\nglobalThis.WebSocket = undefined;\nglobalThis.fetch = ${mockResponses};\n`);
  return plugin;
}

async function makeAstra(server: TestServer, by: PagePerson, ctx: Context) {
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
  const apiKey = "test." + btoa(JSON.stringify(claims)) + ".test";
  await writeFile(join(server.userRoot, "..", "models.json"), JSON.stringify({ providers: { "openai-codex": { apiKey } } }));
  return server.host.root(async root => {
    const things = await root.get(Things, {});
    const workspace = await things.pi({}, root);
    const models = await root.get(SessionModels, { workspace, agents: "new" });
    const [provider] = await until(models.providers, list => list.length > 0, root);
    const made = await makeWorkspace(things, SessionWorkspace, {
      workspace, name: "Thinking", by: { kind: "person", person: by.person },
      input: { model: { provider, model: ids.model(ASTRA), thinking: "high" } },
    }, root);
    return made.workspace;
  }, ctx);
}

test("worker harness isolates persistent turns, rejects busy changes and clears consent on a model switch", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(40000), BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [await mockPlugin(t)] }, ctx);
  t.after(() => server.close(BACKGROUND_CONTEXT));
  const by = await owner(server, ctx);
  const session = sessionOf(await makeAstra(server, by, ctx));
  await server.host.root(async root => {
    const mode = withTicks(await root.get(Mode, { session }), "read", "configure")!;
    const choice = await until(mode.choice, choice => !!choice, root);
    assert.ok(choice && !choice.enabled);
    const { target } = choice;
    const control = await root.get(SessionControl, { session });
    const answers: string[] = [];
    for (const text of ["Fixed", "First", "Second", "Disabled"]) {
      if (text === "First" || text === "Disabled") await mode.set({ target, enabled: text === "First" }, root);
      await control.send({ text, requestId: uuidv7(), author: by }, root);
      assert.equal((await control.answer({}, root)).state, "working");
      await assert.rejects(mode.set({ target, enabled: false }, root), /busy/);
      let result;
      do {
        await delay(30, undefined, { signal: ctx.abortSignal });
        result = await control.answer({ entries: 20 }, root);
      } while (result.state === "working");
      answers.push(text === "Fixed" || text === "Disabled" ? "Fixed request received." : "Persistent request received.");
      assert.deepEqual(result.answers.map(a => a.text), answers);
    }
    await mode.set({ target, enabled: true }, root);
    const access = await root.get(SessionAccess, { session, callerKey: callerKey(by) });
    const agent = withTicks(await root.get(AgentKind.contract, {
      workspace: session, thing: access.answer.value!.agentThing,
    }), "configure")!;
    const setModel = (id: string) => agent.setModel({ conversation: target.conversation,
      model: { provider: target.provider, model: ids.model(id), thinking: "high" } }, root);
    await setModel("gpt-6.2-sol");
    await until(mode.choice, value => value === null, root);
    await setModel(ASTRA);
    const restored = await until(mode.choice, value => !!value, root);
    assert.deepEqual(restored, { target, enabled: false });
  }, ctx);
  assert.deepEqual(server.errors, []);
});

test("New without a project applies persistent to the first Astra request and can return to fixed effort", {
  skip: BROWSER_SKIP, timeout: 45000,
}, async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(40000), BACKGROUND_CONTEXT);
  const plugin = await mockPlugin(t);
  const page = await openPage({ plugins: [plugin], as: owner, viewport: DESKTOP }, ctx);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server, as: by } = page;
  const id = await makeAstra(server, by, ctx);
  await page.open("/?app=pi.coding.app");
  await browser.click(`[data-coding-row="${id}"]`);
  const trigger = "[data-main-foot] [data-providers-thinking]";
  const selected = `document.querySelector('${trigger}')?.textContent`;
  const option = (level: string) => `[data-providers-level="${level}"]`;
  async function key(key: string, windowsVirtualKeyCode: number, modifiers = 0) {
    for (const type of ["keyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key, code: key === "k" ? "KeyK" : key, windowsVirtualKeyCode, modifiers });
    }
  }
  async function palette(query: string, result: string) {
    await key("k", 75, 2);
    await browser.wait(`document.activeElement?.closest('[data-command-menu]')`);
    await browser.call("Input.insertText", { text: query });
    await browser.wait(`document.querySelector('[data-command-row="${result}"]')`);
    await browser.enter();
  }
  async function confirmWithKeyboard() {
    await browser.wait(`document.activeElement?.matches('[data-things-confirm-cancel]')`);
    await key("Tab", 9);
    await browser.wait(`document.activeElement?.textContent === 'Enable persistent'`);
    await browser.enter();
  }
  await browser.wait(`document.querySelector('[data-main-foot] [data-providers-thinking]')`);
  assert.equal(await browser.evaluate(`document.querySelectorAll('${trigger}').length`), 1);
  assert.equal(await browser.evaluate(selected), "high");
  await browser.click(trigger);
  await browser.wait(`document.querySelector('${option("persistent")}')`);
  assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('[data-providers-level]')].slice(-2).map(i => i.textContent)`), ["max", "persistent"]);
  await browser.click(option("persistent"));
  const enable = `[...document.querySelectorAll('button')].find(b => b.textContent === 'Enable persistent')`;
  await browser.wait(enable);
  await browser.evaluate(`${enable}.click()`);
  await browser.wait(`${selected} === 'persistent'`);
  await browser.click("[data-main-foot] [contenteditable=true]");
  await palette("persistent", "Disable persistent reasoning");
  await browser.wait(`${selected} === 'high'`);
  await palette("persistent", "Persistent reasoning…");
  await confirmWithKeyboard();
  await browser.wait(`${selected} === 'persistent'`);
  await browser.click("[data-coding-new]");
  const start = "[data-coding-start-composer]";
  await browser.click(`${start} [data-providers-model-trigger]`);
  const astra = `document.querySelector('[data-providers-model="${ASTRA}"]')`;
  await browser.wait(astra);
  // The provider catalog can still be laying out rows. Select by identity, not stale coordinates.
  await browser.evaluate(`${astra}.click()`);
  await browser.wait(`document.querySelector('${start} [data-providers-model-trigger]')?.textContent.includes('Astra')`);
  await browser.type(`${start} [contenteditable=true]`, "Check");
  await browser.click(`${start} [data-providers-thinking]`);
  await browser.wait(`document.querySelector('${option("persistent")}')`);
  await browser.escape();
  await browser.click(`${start} [contenteditable=true]`);
  await palette("thinking level", "Thinking level…");
  // Changing command pages remounts the search input. Wait for focus before typing.
  await browser.wait(`document.activeElement?.closest('[data-command-menu]')?.querySelector('[data-command-row="persistent"]')`);
  await browser.call("Input.insertText", { text: "pers" });
  await browser.wait(`!document.querySelector('[data-command-row="max"]')`);
  await browser.enter();
  await browser.wait(`document.activeElement?.matches('[data-things-confirm-cancel]')`);
  await browser.enter(); // Cancel should not enable the mode or lose the draft.
  await browser.wait(`document.activeElement?.matches('${start} [contenteditable=true]')`);
  await palette("persistent", "Persistent reasoning…");
  await confirmWithKeyboard();
  await browser.wait(`document.querySelector('${start} [data-providers-thinking]')?.textContent === 'persistent'`);
  await browser.click(`${start} [contenteditable=true]`);
  await browser.enter();
  await browser.wait(`document.body.innerText.includes('Persistent request received.')`);
  await browser.wait(`${selected} === 'persistent'`);
  await browser.size(PHONE);
  await browser.open(await browser.evaluate<string>("location.href"));
  await browser.wait(`${selected} === 'persistent'`);
  await browser.click(trigger);
  await browser.click(option("medium"));
  await browser.wait(`${selected}?.startsWith('medium')`);
  await browser.click(trigger);
  await browser.click(option("max"));
  await browser.wait(`${selected} === 'max'`);
  assert.deepEqual(browser.errors, []);
});
