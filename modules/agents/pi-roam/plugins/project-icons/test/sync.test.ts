import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, SIGN_IN_STORAGE, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, Browser, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";

it("imports a desktop icon, syncs live to a phone and keeps Automatic over stale browser data",
  { skip: BROWSER_SKIP, timeout: 35000 }, async t => {
    const context = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
    const folder = await mkdtemp(join(tmpdir(), "project-icons-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    // Empty-prefix Files completion ranks directories first and returns only 20 entries.
    for (let i = 0; i < 20; i++) await mkdir(join(folder, `dir-${i}`));
    const favicon = join(folder, "favicon.svg");
    await writeFile(favicon, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="8" height="8"/></svg>');
    const page = await openPage({ plugins: [join(import.meta.dirname, "..")], as: owner, viewport: DESKTOP }, context);
    const { server, browser, as: by } = page;
    t.after(() => page.close(BACKGROUND_CONTEXT));
    const id = await server.host.root(async ctx => {
      const things = await ctx.get(Things, {});
      const project = await makeWorkspace(things, Project, {
        workspace: await things.pi({}, ctx), name: "Example project",
        by: { kind: "person", person: by.person }, input: { folder },
      }, ctx);
      return project.workspace;
    }, context);
    const legacy = `pi.page-slot:${by.person}:david.project-icons.icon:${id}`;
    const seed = `localStorage.setItem('${legacy}', JSON.stringify({version: 1, lastUse: Date.now(), value: '🌙'}))`;
    await browser.evaluate(seed);
    await page.open("/?app=pi.coding.app");
    const row = `a[data-coding-row="${id}"]`;
    const icon = `document.querySelector('${row} [data-project-icon]')`;
    await browser.wait(`${icon}?.textContent === '🌙' && !localStorage.getItem('${legacy}')`);

    // Separate browser storage, same test account.
    const phone = await Browser.start();
    t.after(() => phone.close());
    await phone.size(PHONE);
    await phone.open(page.origin + "/_pi-roam/signed-in");
    const token = await browser.evaluate(`localStorage.getItem('${SIGN_IN_STORAGE}')`);
    await phone.evaluate(`localStorage.setItem('${SIGN_IN_STORAGE}', ${JSON.stringify(token)})`);
    await phone.open(await browser.evaluate<string>(`document.querySelector('${row}').href`));
    const title = `document.querySelector('[data-title-bar-title] [data-project-icon]')`;
    await phone.wait(`${title}?.textContent === '🌙' && ${title}.getBoundingClientRect().width > 0`);

    async function picker() {
      await browser.click(`[data-coding-item]:has(${row}) [data-coding-more]`);
      await browser.click('[data-coding-action="david.project-icons.change"]');
      await browser.wait(`document.querySelector('button[aria-pressed]')`);
    }
    await picker();
    await browser.evaluate(`(() => {
      const input = document.querySelector('input[type=file][accept*=".svg"]');
      const transfer = new DataTransfer();
      transfer.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="1000000" height="1000000"/>'], 'huge.svg', {type: 'image/svg+xml'}));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', {bubbles: true}));
    })()`);
    await browser.wait(`document.querySelector('[role=alert]')?.textContent.includes('valid SVG')`);
    await browser.evaluate(`(() => {
      const input = document.querySelector('input[type=file][accept*=".svg"]');
      const transfer = new DataTransfer();
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="8"/></svg>';
      transfer.items.add(new File([svg], 'icon.svg', {type: 'image/svg+xml'}));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', {bubbles: true}));
    })()`);
    await phone.wait(`${title}?.querySelector('img')?.naturalWidth === 64`);
    await picker();
    await browser.evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === '🚀').click()`);
    await phone.wait(`${title}?.textContent === '🚀'`);

    // Work on and the rail request Automatic at once. One download feeds both.
    await browser.click(row);
    const where = `document.querySelector('[data-coding-where="${id}"] [data-project-icon]')`;
    await browser.wait(`${where}?.textContent === '🚀'`);
    const downloads = `performance.getEntriesByType('resource').filter(e =>
      e.name.includes('${id}/') && new URL(e.name).pathname.endsWith('/favicon.svg')).length`;
    assert.equal(await browser.evaluate(downloads), 0);
    assert.equal(await phone.evaluate(downloads), 0);
    await picker();
    await browser.evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Automatic').click()`);
    await browser.wait(`${icon}?.querySelector('img')?.naturalWidth === 64 && ${where}?.querySelector('img')?.naturalWidth === 64`);
    await phone.wait(`${title}?.querySelector('img')?.naturalWidth === 64`);
    assert.equal(await browser.evaluate(downloads), 1);

    await rm(favicon);
    await browser.evaluate(seed);
    await page.open("/?app=pi.coding.app");
    await browser.wait(`${icon}?.textContent === 'EP' && !localStorage.getItem('${legacy}')`);
    await browser.click(`[data-coding-item]:has(${row}) [data-coding-more]`);
    await browser.click('[data-coding-action="pi.coding.rename"]');
    await browser.wait(`document.querySelector('[data-coding-rename]')?.checkVisibility()`);
    assert.equal(await browser.evaluate(`document.querySelector('${row}').checkVisibility()`), false);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(phone.errors, []);
  });
