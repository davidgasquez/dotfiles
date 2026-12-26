import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, PHONE, TEST_MODEL_PROVIDER, openPage, owner, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

const plugin = join(import.meta.dirname, "..");
const plugins = [plugin, join(plugin, "../sidebar")];
const field = "[data-coding-start-composer] [data-message]";
const editor = `document.querySelector('${field}')`;
const rows = `document.querySelectorAll('[data-draft-row]')`;

it("keeps independent drafts when switching sessions and sends only the one reopened", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [...plugins, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, ctx);
  const { browser, server, as } = page;
  try {
    const { workspace, project, session } = await server.host.root(async root => {
      const things = await root.get(Things, {});
      const workspace = await things.pi({}, root);
      const by = { kind: "person", person: as.person } as const;
      const project = (await makeWorkspace(things, Project, { workspace, name: "Alpha", by, input: { folder: server.home } }, root)).workspace;
      const session = (await makeWorkspace(things, SessionWorkspace, { workspace: project, name: "Existing", by, input: {} }, root)).workspace;
      return { workspace, project, session };
    }, ctx);
    await testModelProvider(server, { by: as, workspace, script: ["Received"] }, ctx);
    await page.open("/?app=pi.coding.app");
    const add = `[data-coding-item="${project}"] [data-sidebar-new-session]`;
    const existing = `[data-coding-row="${session}"]`;
    await browser.wait(`document.querySelector('${add}')`);
    if (!await browser.evaluate(`!!document.querySelector('${existing}')`)) await browser.click(`[data-coding-fold="${project}"]`);
    await browser.click(add);
    await browser.wait(`document.querySelector('[data-coding-start-composer="${project}"]')`);
    await browser.type(field, "First idea");
    assert.equal(await browser.evaluate(`${rows}.length`), 0);
    await browser.click(existing);
    await browser.wait(`${rows}.length === 1 && ${rows}[0].innerText.includes('First idea')`);
    assert.equal(await browser.text("[data-draft-row]"), "First idea");
    assert.equal(await browser.evaluate(`${rows}[0].closest("[data-coding-level]").dataset.codingLevel`), project);
    await browser.click(`[data-coding-fold="${project}"]`);
    await browser.wait(`${rows}.length === 0`);
    await browser.click(`[data-coding-fold="${project}"]`);
    await browser.wait(`${rows}.length === 1`);
    await browser.click(add);
    await browser.wait(`${editor}?.textContent === ''`);
    await browser.type(field, "Second idea");
    await browser.click(existing);
    await browser.wait(`${rows}.length === 2 && ${rows}[0].innerText.includes('Second idea')`);
    await browser.reload();
    await browser.wait(`${rows}.length === 2 && ${rows}[0].innerText.includes('Second idea')`);
    await browser.click("[data-draft-open]");
    await browser.wait(`${editor}?.textContent === 'Second idea'`);
    await browser.reload();
    await browser.wait(`${editor}?.textContent === 'Second idea'`);
    await browser.type(field, "edited");
    await browser.wait(`${editor}?.textContent.includes('edited')`);
    assert.doesNotMatch(await browser.text("[data-draft-row]"), /edited/);
    await browser.click(existing);
    await browser.wait(`${rows}[0]?.innerText.includes('edited')`);
    await browser.click("[data-draft-discard]");
    await browser.wait(`${rows}.length === 1 && ${rows}[0].innerText.includes('First idea')`);
    await browser.click("[data-draft-open]");
    await browser.wait(`${editor}?.textContent === 'First idea'`);
    await browser.click(field);
    await browser.enter();
    await browser.wait(`document.querySelector('[data-transcript]')?.innerText.includes('Received')`);
    assert.match(await browser.text("[data-transcript]"), /First idea/);
    assert.equal(await browser.evaluate(`${rows}.length`), 0);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(BACKGROUND_CONTEXT); }
});

it("keeps a refused first send, drops empty drafts, and starts fresh on New", { skip: BROWSER_SKIP, timeout: 45000 }, async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(40000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins, as: owner, viewport: DESKTOP }, ctx);
  const { browser } = page;
  try {
    await page.open("/?app=pi.coding.app");
    await browser.click("[data-coding-new]");
    await browser.type(field, "Not sent");
    await browser.enter();
    await browser.wait(`document.querySelector('[data-coding-start-login]') && ${editor}?.textContent === 'Not sent'`);
    await browser.click("[data-coding-new]");
    await browser.wait(`${editor}?.textContent === '' && ${rows}.length === 1`);
    assert.equal(await browser.evaluate(`${rows}[0].closest('[data-coding-level]').dataset.codingLevel === document.querySelector('[data-coding-places]').dataset.codingPlaces`), true);
    assert.equal(await browser.text("[data-draft-row]"), "Not sent");
    await browser.type(field, "   ");
    await browser.click("[data-draft-open]");
    await browser.wait(`${editor}?.textContent === 'Not sent'`);
    await browser.click(field);
    await browser.evaluate(`document.execCommand('selectAll') && document.execCommand('delete')`);
    await browser.wait(`${editor}?.textContent === ''`);
    await browser.click("[data-coding-new]");
    await browser.wait(`${rows}.length === 0`);
    assert.deepEqual(browser.errors, []);
  } finally { await page.close(BACKGROUND_CONTEXT); }
});

it("reopens in the selected project from the phone drawer", { skip: BROWSER_SKIP, timeout: 45000 }, async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(40000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins, as: owner, viewport: DESKTOP }, ctx);
  const { browser, server, as } = page;
  try {
    const project = await server.host.root(async root => {
      const things = await root.get(Things, {});
      return (await makeWorkspace(things, Project, {
        workspace: await things.pi({}, root), name: "Beta", by: { kind: "person", person: as.person }, input: { folder: server.home },
      }, root)).workspace;
    }, ctx);
    await page.open("/?app=pi.coding.app");
    await browser.type(field, "Project idea");
    await browser.click("button[data-coding-where]");
    await browser.click('[data-command-row="Beta"]');
    const beta = `document.querySelector('[data-coding-where="${project}"]')`;
    await browser.wait(beta);
    await browser.click("[data-coding-new]");
    const group = `[data-sidebar-project="${project}"]`;
    await browser.wait(`document.querySelector('${group}')?.checkVisibility()`);
    if (!await browser.evaluate(`!!document.querySelector('${group} [data-coding-level]')`)) await browser.click(`[data-coding-fold="${project}"]`);
    await browser.wait(`document.querySelector('${group} [data-draft-row]')?.checkVisibility()`);
    assert.equal(await browser.text("[data-draft-row]"), "Project idea");
    await browser.size(PHONE);
    await browser.click("[data-coding-rail-open]");
    await browser.click("[data-draft-open]");
    await browser.wait(`${beta} && ${editor}?.textContent === 'Project idea'`);
    await browser.click(field);
    assert.deepEqual(browser.errors, []);
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
