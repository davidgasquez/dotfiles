import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, ids, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { ASTRA } from "../plugin.ts";

test("Astra offers persistent in one thinking picker and can return to fixed effort", {
  skip: BROWSER_SKIP, timeout: 45000,
}, async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(40000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [join(import.meta.dirname, "..")], as: owner, viewport: DESKTOP }, ctx);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server, as: by } = page;
  // Local test Pi with a dummy provider. Exercise the full picker + worker without submitting a prompt.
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
  await browser.wait(`document.querySelector('[data-main-foot] [data-openai-thinking]')`);
  assert.equal(await browser.evaluate(`document.querySelectorAll('${trigger}').length`), 1);
  assert.equal(await browser.evaluate(`document.querySelector("[data-openai-mode]")`), null);
  assert.equal(await browser.evaluate(selected), "high");
  await browser.click(trigger);
  await browser.wait(`document.querySelector('${option("persistent")}')`);
  assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('[data-providers-level]')].slice(-2).map(i => i.textContent)`), ["max", "persistent"]);
  await browser.click(option("persistent"));
  const enable = `[...document.querySelectorAll('button')].find(b => b.textContent === 'Enable persistent')`;
  await browser.wait(enable);
  await browser.evaluate(`${enable}.click()`);
  await browser.wait(`${selected} === 'persistent'`);
  await browser.size(PHONE);
  await browser.open(await browser.evaluate<string>("location.href"));
  await browser.wait(`${selected} === 'persistent'`);
  await browser.click(trigger);
  await browser.click(option("high"));
  await browser.wait(`${selected} === 'high'`);
  await browser.click(trigger);
  await browser.click(option("max"));
  await browser.wait(`${selected} === 'max'`);
  assert.deepEqual(browser.errors, []);
});
