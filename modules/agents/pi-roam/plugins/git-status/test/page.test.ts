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
import { BROWSER_SKIP, DESKTOP, openPage, owner } from "@earendil-works/pi-roam/v1/testing";

it("shows Git counts, opens the local commit confirmation and clears clean projects on focus", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const plugins = join(import.meta.dirname, "../..");
  const page = await openPage({
    plugins: ["project-icons", "git-status", "sidebar", "catppuccin", "auto-commit"].map(name => join(plugins, name)),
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
    const commit = 'button[aria-label="Auto-commit"]';
    await browser.wait(`document.querySelector('[data-pane-group-end] ${commit} svg')`);
    const add = await browser.box("[data-pane-group-end] [data-coding-add]");
    const check = await browser.box(commit);
    assert.ok(check.x < add.x && add.x - check.x < 52, "Commit immediately before Add");
    await browser.click(commit);
    await browser.wait(`document.body.innerText.includes('Commit locally')`);
    assert.ok(await browser.evaluate(`document.body.innerText.includes('${folder}')`));
    if (process.env.RAIL_SHOT) {
      await new Promise(resolve => setTimeout(resolve, 350));
      await browser.screenshot(process.env.RAIL_SHOT);
    }
    await browser.escape();
    const editor = '[data-main-foot] [data-message]';
    const confirm = `document.body.innerText.includes('Commit locally')`;
    await browser.wait(`!${confirm}`);
    await browser.click(editor);
    await browser.type(editor, "unfinished draft");
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key: "G", code: "KeyG", windowsVirtualKeyCode: 71, modifiers: 10 });
    }
    await browser.wait(confirm);
    await browser.escape();
    await browser.wait(`!${confirm}`);
    await browser.click(editor);
    const input = `document.querySelector('${editor}').textContent`;
    assert.equal(await browser.evaluate(input), "unfinished draft");
    await browser.call("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await browser.call("Input.insertText", { text: "/comm" });
    await browser.wait(`document.body.innerText.includes("Review and commit changes locally")`);
    if (process.env.RAIL_SHOT) await browser.screenshot(process.env.RAIL_SHOT + '.slash.png');
    await browser.call("Input.insertText", { text: "it" });
    await browser.enter();
    await browser.wait(confirm);
    assert.equal(await browser.evaluate(input), "");
    await browser.escape();
    await browser.wait(`!${confirm}`);
    await browser.type(editor, "/comm");
    await browser.wait(`document.body.innerText.includes("Review and commit changes locally")`);
    await browser.enter(); // Accept the suggestion, then click Send.
    await browser.wait(`${input}.trimEnd() === '/commit'`);
    await browser.click("[data-main-foot] [data-composer-send]");
    await browser.wait(confirm);
    assert.equal(await browser.evaluate(input), "");
    await browser.escape();
    await browser.wait(`!${confirm}`);
    await rm(join(folder, "fresh"));
    await browser.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await browser.wait(`!${status}`);
    assert.deepEqual(browser.errors, []);
  } finally {
    await page.close(BACKGROUND_CONTEXT);
    await rm(folder, { recursive: true, force: true });
  }
});
