import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, sessionOf, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, ids, openPage, owner, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

it("keeps a background suggestion across worker shutdown but not after dismissal", { skip: BROWSER_SKIP, timeout: 50000 }, async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(45000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER],
    as: owner, viewport: DESKTOP, idleMs: 300,
  }, ctx);
  const { server, browser, as: by } = page;
  const suggestion = "check the sidebar on mobile";
  try {
    const workspace = await server.host.root(async root => (await root.get(Things, {})).pi({}, root), ctx);
    const provider = await testModelProvider(server, { by, workspace, script: [suggestion] }, ctx);
    const session = await server.host.root(async root => {
      const made = await makeWorkspace(await root.get(Things, {}), SessionWorkspace, {
        workspace, name: "Away", by: { kind: "person", person: by.person },
        input: { model: { provider, model: ids.model("faux-thinking"), thinking: "high" } },
      }, root);
      const session = sessionOf(made.workspace);
      const control = await root.get(SessionControl, { session });
      await control.send({ text: "fix the sidebar", requestId: uuidv7(), author: { kind: "person", person: by.person, name: by.name } }, root);
      while (!(await control.answer({ entries: 10 }, root)).answers.length)
        await delay(20, undefined, { signal: ctx.abortSignal });
      return session;
    }, ctx);
    async function stopped() {
      for (let i = 0; i < 120; i++) {
        if (!(await server.workers(ctx))[session]) return;
        await delay(50);
      }
      assert.fail("worker kept alive");
    }
    const field = 'document.querySelector("[data-main-foot] [data-message]")';
    const ghost = () => browser.evaluate<string | undefined>(field + "?.dataset.nextPrompt");
    async function visit() {
      await page.open("/?app=pi.coding.app");
      await browser.click('[data-coding-row="' + session + '"]');
      await browser.wait(field);
      await browser.wait("document.querySelector('[data-next-state]')");
    }
    await stopped();
    await visit();
    for (let i = 0; i < 40 && !(await ghost()); i++) await delay(50);
    assert.equal(await ghost(), suggestion);
    await browser.click("[data-main-foot] [data-message]");
    await browser.escape();
    assert.equal(await ghost(), undefined);
    await delay(150);
    await browser.call("Page.navigate", { url: "about:blank" });
    await stopped();
    await visit();
    await delay(400);
    assert.equal(await ghost(), undefined);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
