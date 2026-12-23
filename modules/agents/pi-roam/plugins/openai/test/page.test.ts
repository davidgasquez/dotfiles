import assert from "node:assert/strict";
import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, ids, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { ASTRA } from "../plugin.ts";

// Installed only in a disposable copy of the test worker. Report the first actual
// serialized request back through the normal stream rather than trusting the picker.
async function mockResponses(_url: unknown, init: RequestInit) {
  const body = JSON.parse(String(init.body));
  const persistent = body.reasoning?.experimental?.persistent?.deadline === "24h" && !body.reasoning.effort &&
    body.tools.some((tool: { type: string }) => tool.type === "clock");
  const text = persistent ? "Persistent request received." : "Fixed request received.";
  const output = [
    { type: "reasoning_deadline", id: "rd_1", reason: "activated", deadline: "2027-01-02T00:00:00Z" },
    { type: "message", role: "assistant", id: "msg_1", phase: "final_answer", status: "completed",
      content: [{ type: "output_text", text, annotations: [] }] },
  ];
  const response = { id: "resp_1", status: "completed", output };
  const events = [{ type: "response.created", response },
    ...output.map((item, output_index) => ({ type: "response.output_item.done", item, output_index })),
    { type: "response.completed", response }];
  return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

test("New without a project applies persistent to the first Astra request and can return to fixed effort", {
  skip: BROWSER_SKIP, timeout: 45000,
}, async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(40000), BACKGROUND_CONTEXT);
  const plugin = await mkdtemp(join(tmpdir(), "openai-picker-"));
  t.after(() => rm(plugin, { recursive: true, force: true }));
  await cp(join(import.meta.dirname, ".."), plugin, { recursive: true, filter: path => !path.endsWith("/node_modules") });
  await appendFile(join(plugin, "worker.ts"), `\nglobalThis.fetch = ${mockResponses};\n`);
  const page = await openPage({ plugins: [plugin], as: owner, viewport: DESKTOP }, ctx);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server, as: by } = page;
  await writeFile(join(server.userRoot, "..", "models.json"), JSON.stringify({ providers: { openai: { apiKey: "sk-dummy" } } }));
  const id = await server.host.root(async root => {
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
  assert.equal(await browser.evaluate(`document.querySelector("[data-openai-thinking]")`), null);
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
  await browser.click(`[data-providers-model="${ASTRA}"]`);
  await browser.type(`${start} [contenteditable=true]`, "Check");
  await browser.click(`${start} [data-providers-thinking]`);
  await browser.wait(`document.querySelector('${option("persistent")}')`);
  await browser.escape();
  await browser.click(`${start} [contenteditable=true]`);
  await palette("thinking level", "Thinking level…");
  await browser.wait(`document.querySelector('[data-command-row="persistent"]')`);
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
