import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";

it("skips session-only folds and retargets + when the drawer replaces the row", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [join(import.meta.dirname, "..")], as: owner, viewport: DESKTOP, colorScheme: "light",
  }, context);
  const { browser, server, as } = page;
  const folder = await mkdtemp(join(tmpdir(), "sidebar-"));
  try {
    const { project, session } = await server.host.root(async ctx => {
      const things = await ctx.get(Things, {});
      const by = { kind: "person", person: as.person } as const;
      const project = await makeWorkspace(things, Project, {
        workspace: await things.pi({}, ctx), name: "Project", by, input: { folder },
      }, ctx);
      const session = await makeWorkspace(things, SessionWorkspace, {
        workspace: project.workspace, name: "Session", by, input: {},
      }, ctx);
      return { project: project.workspace, session: session.workspace };
    }, context);
    await page.open("/?app=pi.coding.app");
    const add = `[data-coding-item="${project}"] [data-sidebar-new-session]`;
    const fold = `[data-coding-fold="${project}"]`;
    const row = `document.querySelector('[data-coding-row="${session}"]')`;
    await browser.wait(`document.querySelector('${add}')`);
    if (!await browser.evaluate(`!!${row}`)) await browser.click(fold);
    await browser.wait(row);
    // Count project scans, not just DOM replacements: React reuses the portal even after a rescan.
    await browser.evaluate(`(() => {
      const rail = document.querySelector('[data-coding-rail]');
      const query = rail.querySelectorAll.bind(rail);
      rail.dataset.scans = '0';
      rail.querySelectorAll = selector => {
        if (selector.includes('data-coding-fold')) rail.dataset.scans++;
        return query(selector);
      };
    })()`);
    await browser.click(fold);
    await browser.wait(`!${row}`);
    await browser.click(fold);
    await browser.wait(row);
    assert.equal(await browser.evaluate(`document.querySelector('[data-coding-rail]').dataset.scans`), "0");
    await browser.click(`[data-coding-item="${project}"] [data-coding-more]`);
    await browser.wait(`document.querySelector('${fold} > span:last-child')?.checkVisibility()`);
    await browser.click('[data-coding-action="pi.coding.rename"]');
    await browser.wait(`document.querySelector('[data-coding-rename]') && !document.querySelector('${add}').checkVisibility()`);
    await browser.escape();
    await browser.wait(`document.querySelector('${add}').checkVisibility()`);
    await browser.size({ ...PHONE, width: 320 });
    await browser.click("[data-coding-rail-open]");
    await browser.wait(`document.querySelector('${fold} > span:last-child')?.checkVisibility()`);
    const plus = await browser.box(add);
    assert.ok(plus.width >= 40 && plus.x + plus.width <= (await browser.box(fold)).x);
    await browser.click(add);
    await browser.wait(`document.querySelector('[data-coding-start-composer="${project}"]')`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(BACKGROUND_CONTEXT);
    await rm(folder, { recursive: true, force: true });
  }
});
