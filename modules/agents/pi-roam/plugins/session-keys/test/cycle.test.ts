import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";

it("cycles only visible live sessions in both directions with Archive expanded", { skip: BROWSER_SKIP, timeout: 45000 }, async t => {
  const context = withAbortSignal(AbortSignal.timeout(40000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [join(import.meta.dirname, "..")], as: owner, viewport: DESKTOP }, context);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server } = page;
  const { pin, live, project, child, archived } = await server.host.root(async ctx => {
    const things = await ctx.get(Things, {});
    const root = await things.pi({}, ctx);
    const by = { kind: "person", person: page.as.person } as const;
    const session = async (name: string, workspace = root) => (await makeWorkspace(things, SessionWorkspace, {
      workspace, name, by, input: {},
    }, ctx)).workspace;
    const { workspace: project } = await makeWorkspace(things, Project, {
      workspace: root, name: "Project", by, input: { folder: server.home },
    }, ctx);
    return {
      pin: await session("Pinned"), live: await session("Live"), archived: await session("Archived"),
      project, child: await session("Child", project),
    };
  }, context);
  await page.open("/?app=pi.coding.app");
  await browser.click(`[data-coding-item="${pin}"] [data-coding-more]`);
  await browser.click('[data-coding-action="pi.coding.pin"]');
  await browser.wait(`document.querySelector('[data-coding-pinned-item="${pin}"]')`);
  await browser.click(`[data-coding-item="${archived}"] [data-coding-more]`);
  await browser.click('[data-coding-action="pi.coding.archive"]');
  await browser.click("[data-coding-archive-fold]");
  const restore = `document.querySelector('[data-coding-restore-line="${archived}"]')?.checkVisibility()`;
  await browser.wait(restore);

  const keys = {
    "Ctrl+Tab": { key: "Tab", windowsVirtualKeyCode: 9, modifiers: 2 },
    "Ctrl+Shift+Tab": { key: "Tab", windowsVirtualKeyCode: 9, modifiers: 10 },
    "Ctrl+Alt+Down": { key: "ArrowDown", windowsVirtualKeyCode: 40, modifiers: 3 },
    "Ctrl+Alt+Up": { key: "ArrowUp", windowsVirtualKeyCode: 38, modifiers: 3 },
  };
  async function cycle(shortcut: keyof typeof keys, expected: string, railVisible = true) {
    const event = keys[shortcut];
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, code: event.key, ...event });
    }
    const current = `[data-coding-row="${expected}"][aria-current="page"]`;
    await browser.wait(`location.pathname.includes('${expected}') && document.querySelector('${current}')`);
    assert.equal(await browser.evaluate(restore), railVisible);
  }
  await cycle("Ctrl+Tab", pin);
  await cycle("Ctrl+Shift+Tab", live); // Project folded.
  await browser.click(`[data-coding-fold="${project}"]`);
  await browser.wait(`document.querySelector('[data-coding-row="${child}"]')?.checkVisibility()`);
  await cycle("Ctrl+Alt+Down", child);
  await cycle("Ctrl+Tab", pin);
  await cycle("Ctrl+Shift+Tab", child);
  await cycle("Ctrl+Alt+Up", live);
  await browser.click(`[data-coding-item="${child}"] [data-coding-more]`);
  await browser.click('[data-coding-action="pi.coding.rename"]');
  await browser.wait(`document.querySelector('[data-coding-row="${child}"][hidden]')`);
  await cycle("Ctrl+Alt+Down", pin);

  await browser.click("[data-coding-rail-collapse]");
  await browser.wait(`${restore} === false`);
  await cycle("Ctrl+Tab", live, false);
  await browser.size(PHONE);
  await browser.wait(`document.querySelector('[data-coding-drawer-kept]:not([data-coding-drawer]) [data-coding-pinned-item="${pin}"]') && ${restore} === false`);
  await cycle("Ctrl+Alt+Up", pin, false);
  assert.deepEqual(browser.errors, []);
  assert.deepEqual(server.errors, []);
});
