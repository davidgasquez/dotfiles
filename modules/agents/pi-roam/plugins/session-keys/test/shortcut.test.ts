import assert from "node:assert/strict";
import { mkdtemp, readlink, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, openPage, owner } from "@earendil-works/pi-roam/v1/testing";

it("opens an existing local project by real path and never creates a missing one", { skip: BROWSER_SKIP, timeout: 35000 }, async t => {
  const runtime = await mkdtemp(join(tmpdir(), "session-keys-"));
  const old = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtime;
  t.after(async () => {
    if (old === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = old;
    await rm(runtime, { recursive: true, force: true });
  });
  const context = withAbortSignal(AbortSignal.timeout(45000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [join(import.meta.dirname, "..")], as: owner, viewport: DESKTOP }, context);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server } = page;
  const folder = await mkdtemp(join(runtime, "project with spaces "));
  const alias = join(runtime, "alias");
  await symlink(folder, alias);
  const id = await server.host.root(async ctx => {
    const things = await ctx.get(Things, {});
    const made = await makeWorkspace(things, Project, {
      workspace: await things.pi({}, ctx), name: "Example", by: { kind: "person", person: page.as.person }, input: { folder: alias },
    }, ctx);
    return made.workspace;
  }, context);
  const request = join(runtime, "pi-roam-project");
  async function press(key = "p") {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers: 3 });
    }
  }
  await page.open("/?app=pi.coding.app");
  await browser.wait(`document.querySelector('a[data-coding-row="${id}"]')`);
  const stderr = t.mock.method(process.stderr, "write");
  await symlink(folder, request);
  await press();
  await browser.wait(`location.pathname.includes('${id}')`);
  await assert.rejects(readlink(request), { code: "ENOENT" });
  await press("n");
  await browser.wait(`document.body.innerText.includes("without a project") && document.activeElement?.matches("[data-message]")`);
  await symlink(runtime, request);
  await press();
  await assert.doesNotReject(async () => {
    for (let i = 0; i < 50; i++) {
      if (await readlink(`${request}.missing`).catch(() => null) === runtime) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail("Missing project not reported");
  });
  await symlink(folder, request);
  await browser.click("[data-account]");
  await browser.wait(`document.querySelector('[role="dialog"]')?.checkVisibility()`);
  await press();
  await press("n");
  assert.equal(await readlink(request), folder);
  const lines = stderr.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("david.sessionkeys:"));
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /^david\.sessionkeys: task=desktop_project outcome=success ms=\d+\n$/);
  assert.match(lines[1]!, /^david\.sessionkeys: task=desktop_project outcome=missing ms=\d+\n$/);
  assert.equal(await browser.evaluate(`!!document.querySelector('[role="dialog"]')?.checkVisibility()`), true);
  await browser.escape();
  await browser.wait(`!document.querySelector('[role="dialog"]')?.checkVisibility()`);
  assert.deepEqual(browser.errors, []);
});
