import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";

it("shows Git counts, survives a drawer swap and clears clean projects on focus", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const plugins = join(import.meta.dirname, "../..");
  const page = await openPage({
    plugins: ["project-icons", "git-status", "sidebar", "catppuccin"].map(name => join(plugins, name)),
    as: owner, viewport: DESKTOP, colorScheme: "dark",
  }, context);
  const { server, browser, as: by } = page;
  const folder = await mkdtemp(join(tmpdir(), "test-rail-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder });
    await writeFile(join(folder, "fresh"), "first\nsecond\n");
    const { id, session } = await server.host.root(async ctx => {
      const things = await ctx.get(Things, {});
      const workspace = await things.pi({}, ctx);
      const made = await makeWorkspace(things, Project, {
        workspace, name: "Example project", by: { kind: "person", person: by.person }, input: { folder },
      }, ctx);
      const session = await makeWorkspace(things, SessionWorkspace, {
        workspace: made.workspace, name: "Sample session", by: { kind: "person", person: by.person }, input: {},
      }, ctx);
      return { id: made.workspace, session: session.workspace };
    }, context);
    await page.open("/?app=pi.coding.app");
    const row = `document.querySelector('a[data-coding-row="${id}"]')?.closest('[data-coding-item]')`;
    const status = `${row}?.querySelector('[data-git-status]')`;
    await browser.wait(`${row}?.querySelector('[data-project-icon]')`);
    await browser.wait(`${status}?.textContent === '+2'`);
    if (!await browser.evaluate(`!!document.querySelector('[data-coding-row="${session}"]')`)) {
      await browser.click(`[data-coding-fold="${id}"]`);
    }
    await browser.click(`a[data-coding-row="${session}"]`);
    await browser.wait(`document.querySelector('[data-ctp-path] [data-project-icon]')`);
    await browser.size({ ...PHONE, width: 320 });
    await browser.wait(`document.querySelector('[data-title-bar-title] [data-project-icon]')?.checkVisibility()`);
    await browser.click("[data-coding-rail-open]");
    await browser.wait(`${status}?.getBoundingClientRect().height > 0`);
    assert.ok(await browser.evaluate(`(() => {
      const item = ${row};
      const name = item.querySelector('[data-coding-row-name]').getBoundingClientRect();
      const counts = item.querySelector('[data-git-status]');
      const badge = counts.getBoundingClientRect();
      const add = item.querySelector('[data-sidebar-new-session]').getBoundingClientRect();
      return badge.height > 0 && badge.top >= name.bottom && badge.right <= add.left &&
        counts.scrollWidth <= counts.clientWidth;
    })()`), "Git totals fit below the project name and before the touch controls");
    await rm(join(folder, "fresh"));
    await browser.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await browser.wait(`!${status}`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(BACKGROUND_CONTEXT);
    await rm(folder, { recursive: true, force: true });
  }
});
