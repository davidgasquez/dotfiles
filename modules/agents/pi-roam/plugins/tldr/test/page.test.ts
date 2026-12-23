import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, sessionOf, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, PHONE, ids, openPage, owner, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

it("catches up from a cold session on desktop and phone without changing the chat or draft", {
  skip: BROWSER_SKIP, timeout: 60000,
}, async () => {
  const context = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER, ...(process.env.TEST_THEME ? [process.env.TEST_THEME] : [])],
    as: owner, viewport: DESKTOP, colorScheme: "dark", idleMs: 300,
  }, context);
  const { server, browser, as: by } = page;
  try {
    const workspace = await server.host.root(async ctx => (await ctx.get(Things, {})).pi({}, ctx), context);
    const lines = ["Safari login works again.", "Pi changed the cookie settings.", "Pi still needs to test mobile login."];
    await testModelProvider(server, { by, workspace, name: "Recaps", script: [lines.map(line => `- ${line}`).join("\n")] }, context);
    const path = "/-/plugin/david.tldr?app=pi.chrome.plugins";
    await page.open(path);
    await browser.click("[data-tldr-options] [data-providers-model-trigger]");
    await browser.click('[data-providers-model="faux-thinking"]');
    await browser.wait(`document.querySelector('[data-tldr-options] [data-providers-thinking]')`);
    assert.match(await browser.evaluate<string>(`document.querySelector('[data-tldr-options]').innerText`), /off/i);
    const provider = await testModelProvider(server, { by, workspace, name: "Chat", script: ["Fixed the cookie."] }, context);
    const session = await server.host.root(async ctx => {
      const made = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, {
        workspace, name: "Safari login", by: { kind: "person", person: by.person },
        input: { model: { provider, model: ids.model("faux-thinking"), thinking: "high" } },
      }, ctx);
      const session = sessionOf(made.workspace);
      const control = await ctx.get(SessionControl, { session });
      await control.send({ text: "Fix login", requestId: uuidv7(), author: { kind: "person", person: by.person, name: by.name } }, ctx);
      while (!(await control.answer({ entries: 10 }, ctx)).answers.length)
        await delay(20, undefined, { signal: context.abortSignal });
      return session;
    }, context);
    while ((await server.workers(context))[session]) await delay(50, undefined, { signal: context.abortSignal });
    await page.open("/?app=pi.coding.app");
    await browser.click(`[data-coding-row="${session}"]`);
    const editor = "[data-main-foot] [data-message]";
    await browser.type(editor, "unfinished draft");
    // The automatic recap must already be there before we first touch the button.
    await browser.wait(`document.querySelector('[data-tldr-turn]')`);
    for (const viewport of [DESKTOP, PHONE]) {
      await browser.size(viewport);
      if (viewport === DESKTOP) {
        const box = await browser.box("[data-tldr]");
        await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + box.width / 2, y: box.y + box.height / 2 });
      } else {
        await browser.click("[data-tldr]");
      }
      await browser.wait(`document.querySelector('[data-tldr-panel] button[aria-label="Update recap"] svg')`);
      assert.deepEqual(await browser.evaluate(`Array.from(document.querySelectorAll('[data-tldr-panel] li'), li => li.textContent)`), lines);
      assert.equal(await browser.evaluate(`document.querySelector("[data-tldr-panel]").innerText.includes("Thread recap")`), false);
      const panel = await browser.box("[data-tldr-panel]");
      assert.ok(panel.x >= 0 && panel.x + panel.width <= viewport.width + 1);
      await browser.escape();
      await browser.wait(`!document.querySelector('[data-tldr-panel]')`);
      assert.equal(await browser.evaluate(`document.querySelector('${editor}').textContent`), "unfinished draft");
    }
    await server.host.root(async ctx => {
      const control = await ctx.get(SessionControl, { session });
      assert.equal((await control.answer({ entries: 10 }, ctx)).answers.length, 1);
    }, context);
    // Turning off background work must still let the person request a recap.
    await browser.size(DESKTOP);
    await page.open(path);
    await browser.click("[data-tldr-automatic]");
    await browser.wait(`document.querySelector('[data-tldr-settings]')?.innerText.includes('only when')`);
    await browser.click("[data-tldr-follow]");
    await browser.click("[data-tldr-thinking] button");
    await browser.click('[data-pick-option="medium"]');
    await browser.wait(`document.querySelector('[data-tldr-thinking]')?.innerText.includes('Medium')`);
    await server.host.root(async ctx => {
      const control = await ctx.get(SessionControl, { session });
      await control.send({ text: "Test mobile too", requestId: uuidv7(), author: { kind: "person", person: by.person, name: by.name } }, ctx);
      while ((await control.answer({ entries: 10 }, ctx)).answers.length < 2)
        await delay(20, undefined, { signal: context.abortSignal });
    }, context);
    while ((await server.workers(context))[session]) await delay(50, undefined, { signal: context.abortSignal });
    await page.open("/?app=pi.coding.app");
    await browser.click(`[data-coding-row="${session}"]`);
    await browser.wait(`document.querySelector('[data-tldr-turn]')`);
    const before = await browser.evaluate(`document.querySelector('[data-tldr]').dataset.tldrTurn`);
    await browser.click("[data-tldr]");
    await browser.wait(`document.querySelector('[data-tldr-panel] li')`);
    // Opening after a newer turn and a model switch still reads the last saved recap.
    assert.equal(await browser.evaluate(`document.querySelector('[data-tldr-panel] li').textContent`), lines[0]);
    assert.equal(await browser.evaluate(`document.querySelector('[data-tldr]').dataset.tldrTurn`), before);
    await browser.click('[data-tldr-panel] button[aria-label="Update recap"]');
    await browser.wait(`document.querySelector('[data-tldr-panel] li')?.textContent === 'Fixed the cookie.'`);
    assert.notEqual(await browser.evaluate(`document.querySelector('[data-tldr]').dataset.tldrTurn`), before);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } catch (e) {
    console.log((await browser.evaluate<string>("document.body.innerText")).slice(-700), browser.errors.slice(-3), server.errors.slice(-3));
    throw e;
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
