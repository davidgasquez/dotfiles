import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, sessionOf, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, ids, openPage, owner, PHONE, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

test("browse without switching, search across providers and change effort on desktop and phone", {
  skip: BROWSER_SKIP, timeout: 60000,
}, async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const plugins = ["model-picker", "openai", "catppuccin"].map(p => join(import.meta.dirname, "../..", p));
  const page = await openPage({ plugins: [...plugins, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP, colorScheme: "dark" }, ctx);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server } = page;
  const astra = "gpt-6.3-astra";
  const config = join(server.userRoot, "..", "models.json");
  await writeFile(config, JSON.stringify({ providers: {
    "openai-codex": { apiKey: "fixture" }, anthropic: { apiKey: "fixture" },
  } }));
  const workspace = await server.host.root(async root => {
    const things = await root.get(Things, {});
    const workspace = await things.pi({}, root);
    const models = await root.get(SessionModels, { workspace, agents: "new" });
    await until(models.providers, list => list.length === 2, root);
    const { provider } = (await models.list!({}, root)).find(row => row.providerName === "OpenAI Codex")!;
    const session = await makeWorkspace(things, SessionWorkspace, {
      workspace, name: "Picker", by: { kind: "person", person: page.as.person },
      input: { model: { provider, model: ids.model(astra), thinking: "off" } },
    }, root);
    return sessionOf(session.workspace);
  }, ctx);
  await testModelProvider(server, { by: page.as, workspace }, ctx);
  await page.open("/?app=pi.coding.app");
  await browser.click(`[data-coding-row="${workspace}"]`);
  const trigger = "[data-main-foot] [data-providers-model-trigger]";
  const title = `document.querySelector('${trigger}')?.title`;
  const panel = "document.querySelector('[data-model-panel]')";
  const level = (id: string) => `[data-providers-level="${id}"]`;
  await browser.wait(`${title}?.includes("Astra") && ${title}.includes("Minimal")`);
  await browser.click(trigger);
  await browser.wait(`document.querySelector('${level("persistent")}')`);
  // Astra requires reasoning. Adding Persistent must not reintroduce unsupported levels.
  assert.equal(await browser.evaluate(`document.querySelectorAll('${level("off")}').length`), 0);
  // Re-picking the displayed level must not overwrite Off. Terra can run at Off.
  await browser.click(level("minimal"));
  await browser.wait(`!${panel}`);
  await browser.click(trigger);
  await browser.wait("document.activeElement?.matches('[data-providers-search]')");
  await browser.click('[data-column="providers"] [aria-label="Anthropic"]');
  assert.match(await browser.evaluate<string>(title), /Astra/);
  await browser.type("[data-model-panel] input", "6.1 terra");
  await browser.wait(`document.querySelector('[data-providers-model="gpt-6.1-terra"]')`);
  // WebKit can deliver the IME's confirming Enter after composition ends.
  assert.ok(await browser.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown",
    { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }))`));
  await browser.enter();
  await browser.wait(`${title}.includes("Terra") && ${title}.includes("Off")`);
  assert.ok(!await browser.evaluate(`document.querySelector('${level("persistent")}')`));
  await browser.wait("document.activeElement?.matches('[data-providers-level=off]')");
  await browser.click(level("medium"));
  await browser.wait(`!${panel} && ${title}.includes("Medium")`);
  await browser.wait("document.activeElement?.matches('[contenteditable=true]')");
  await browser.click(trigger);
  await browser.click(`[data-providers-model="${astra}"]`);
  await browser.click(level("persistent"));
  await browser.wait("document.activeElement?.matches('[data-things-confirm-cancel]')");
  await browser.enter();
  await browser.wait(`!${panel} && !document.querySelector('[data-things-confirm-cancel]')`);
  await browser.click(trigger);
  await browser.click(level("persistent"));
  await browser.click("[data-things-confirm-go]");
  await browser.wait(`${title}.includes("persistent")`);
  // New has no existing session. Pick with the keyboard, then dismiss
  // without changing the level or submitting a message.
  await browser.click("[data-coding-new]");
  const start = "[data-coding-start-composer] [data-providers-model-trigger]";
  await browser.click(start);
  await browser.wait("document.activeElement?.matches('[data-providers-search]')");
  await browser.call("Input.insertText", { text: "codex 6.3 astra" });
  await browser.wait("document.querySelectorAll('[data-providers-model]').length === 1");
  await browser.enter();
  await browser.wait("document.activeElement?.matches('[data-providers-level]')");
  await browser.escape();
  await browser.wait(`!${panel} && document.querySelector('${start}').title.includes("Astra")`);
  await browser.click(`[data-coding-row="${workspace}"]`);
  await browser.wait(`${title}?.includes("persistent")`);
  await browser.size(PHONE);
  await browser.open(await browser.evaluate<string>("location.href"));
  await browser.wait(`${title}?.includes("persistent")`);
  await browser.click(trigger);
  await browser.wait(`${panel}`);
  assert.ok(!await browser.evaluate("document.activeElement.matches('input')"));
  await browser.click(level("medium"));
  await browser.wait(`!${panel} && ${title}.includes("Medium")`);
  await browser.click(trigger);
  await browser.click(level("persistent"));
  await browser.wait("document.querySelector('[data-things-confirm-cancel]')");
  await browser.click("[data-things-confirm-cancel]");
  await browser.wait("!document.querySelector('[data-things-confirm-cancel]')");
  await browser.click(trigger);
  await browser.click(level("max"));
  await browser.wait(`!${panel} && ${title}.includes("Max")`);
  // Removing the provider leaves the choice intact, with every fixed level available.
  await writeFile(config, JSON.stringify({ providers: { anthropic: { apiKey: "fixture" } } }));
  await browser.wait(`${title}?.includes("${astra} · Unavailable · Max")`);
  await browser.click(trigger);
  await browser.wait(`document.querySelector('${level("max")}[aria-pressed="true"]')`);
  assert.deepEqual(await browser.evaluate(`Array.from(document.querySelectorAll('[data-providers-level]'),
    button => button.dataset.providersLevel)`), THINKING_LEVELS);
  await browser.click('[data-column="providers"] [aria-label="Faux"]');
  await browser.click('[data-providers-model="faux-1"]');
  await browser.wait(`!${panel} && ${title}.includes("faux-1")`);
  await browser.click(trigger);
  await browser.wait(`${panel}`);
  assert.equal(await browser.evaluate("document.querySelectorAll('[data-providers-level]').length"), 0);
  assert.deepEqual(browser.errors, []);
});
