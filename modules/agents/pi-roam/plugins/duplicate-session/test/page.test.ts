import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, DESKTOP, ids, openPage, owner, TEST_MODEL_PROVIDER, testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";

it("opens a populated copy from the native project sidebar menu", { skip: BROWSER_SKIP }, async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, ctx);
  const { browser, server, as } = page;
  const folder = await mkdtemp(join(tmpdir(), "duplicate-"));
  try {
    const { project, session } = await server.host.root(async root => {
      const things = await root.get(Things, {});
      const workspace = await things.pi({}, root);
      const provider = await testModelProvider(server, { by: as, workspace, script: ["Original answer"] }, ctx);
      const by = { kind: "person", person: as.person } as const;
      const project = await makeWorkspace(things, Project, { workspace, name: "Project", by, input: { folder } }, root);
      const session = await makeWorkspace(things, SessionWorkspace, {
        workspace: project.workspace, name: "My session", by,
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
      }, root);
      return { project: project.workspace, session: session.workspace };
    }, ctx);
    await page.open("/?app=pi.coding.app");
    const row = `[data-coding-row="${session}"]`;
    await browser.wait(`document.querySelector('[data-coding-fold="${project}"]')`);
    if (!await browser.evaluate(`!!document.querySelector('${row}')`)) await browser.click(`[data-coding-fold="${project}"]`);
    await browser.click(row);
    await browser.type("[data-main-foot] [data-message]", "Original question");
    await browser.click("[data-main-foot] [data-composer-send]");
    const transcript = 'document.querySelector("[data-transcript]")?.innerText';
    await browser.wait(`${transcript}?.includes('Original answer')`);
    // Duplicate from another view, not the current transcript.
    await browser.click(`[data-coding-row="${project}"]`);
    await browser.evaluate(`document.querySelector('[data-coding-item="${session}"] [data-coding-more]').click()`);
    await browser.wait(`document.querySelector('[data-coding-action="david.duplicate.session"]')`);
    assert.deepEqual(await browser.evaluate(`Array.from(document.querySelectorAll('[data-coding-action]'),
      item => item.dataset.codingAction).filter(id => ['pi.coding.share', 'david.duplicate.session', 'pi.coding.settings'].includes(id))`),
      ["pi.coding.share", "david.duplicate.session", "pi.coding.settings"]);
    await browser.click('[data-coding-action="david.duplicate.session"]');
    await browser.wait(`document.querySelector('[data-coding-row][aria-current="page"]')?.innerText.includes('Copy of My session')`);
    await browser.wait(`${transcript}?.includes('Original question') && ${transcript}?.includes('Original answer')`);
    assert.ok(await browser.evaluate(`!!document.querySelector('${row}')`));
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } catch (error) {
    console.log(await browser.evaluate("document.body.innerText"), browser.errors, server.errors);
    throw error;
  } finally {
    await page.close(BACKGROUND_CONTEXT);
    await rm(folder, { recursive: true, force: true });
  }
});
