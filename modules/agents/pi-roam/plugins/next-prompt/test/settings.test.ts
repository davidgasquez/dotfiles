import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, sessionOf, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, callAnswer, DESKTOP, PHONE, ids, openPage, owner, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

const path = "/-/plugin/david.next-prompt?app=pi.chrome.plugins";
it("settings live on Next Prompt only; saved model and thinking survive navigation", { skip: BROWSER_SKIP, timeout: 50000 }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(45000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER, ...(process.env.TEST_THEME ? [process.env.TEST_THEME] : [])],
    as: owner, viewport: DESKTOP, colorScheme: "dark",
  }, context);
  const { server, browser, as: by } = page;
  try {
    const workspace = await server.host.root(async ctx => (await ctx.get(Things, {})).pi({}, ctx), context);
    await testModelProvider(server, { by, workspace, name: "Suggestions", script: ["check the tests"] }, context);
    await page.open(path);
    const section = "document.querySelector('[data-next-settings]')";
    const row = () => browser.evaluate<string>(section + "?.innerText");
    await browser.wait(section + "?.querySelector('[data-next-thinking]')");
    assert.match(await row(), /Low/i);
    await browser.click("[data-next-thinking] button");
    await browser.click('[data-pick-option="medium"]');
    await browser.wait(section + "?.innerText.includes('Medium')");
    await browser.click("[data-next-follow]");
    await browser.click("[data-next-options] [data-providers-model-trigger]");
    await browser.click('[data-providers-model="faux-thinking"]');
    await browser.wait(section + "?.querySelector('[data-providers-thinking]')");
    assert.match(await row(), /medium/i);
    await browser.click("[data-next-options] [data-providers-thinking]");
    await browser.click('[data-providers-level="high"]');
    await browser.wait(section + "?.innerText.toLowerCase().includes('high')");
    await page.open("/-/plugin/pi.sessions?app=pi.chrome.plugins");
    await browser.wait("document.querySelector('[data-chrome-plugin-facts]')");
    assert.equal(await row(), undefined);
    // A second provider, added after choosing the first, answers ordinary chat.
    const chat = await testModelProvider(server, { by, workspace, name: "Chat", script: [callAnswer("bash", { command: "sleep 0.6" }), "chat reply"] }, context);
    await server.host.root(async ctx => {
      const made = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, {
        workspace, name: "Independent models", by: { kind: "person", person: by.person },
        input: { model: { provider: chat, model: ids.model("faux-1"), thinking: "off" } },
      }, ctx);
      const control = await ctx.get(SessionControl, { session: sessionOf(made.workspace) });
      await control.send({ text: "what next?", requestId: uuidv7(),
        author: { kind: "person", person: by.person, name: by.name } }, ctx);
      // An agent reports progress during a human turn while the user is in Settings.
      await delay(125);
      assert.equal((await control.answer({ entries: 8 }, ctx)).state, "working");
      await control.send({ text: "internal progress report", requestId: uuidv7(), whenBusy: "steer",
        author: { kind: "agent", session: sessionOf(made.workspace), name: "Reporter" } }, ctx);
      for (let n = 0; n < 100 && !(await control.answer({ entries: 8 }, ctx)).answers.length; n++) await delay(50);
      await page.open("/?app=pi.coding.app");
      await browser.click('[data-coding-row="' + made.workspace + '"]');
      const field = "document.querySelector('[data-main-foot] [data-message]')";
      await browser.wait(field);
      for (let n = 0; n < 60 && !(await browser.evaluate(field + ".dataset.nextPrompt")); n++) await delay(50);
      const outcome = await browser.evaluate("document.querySelector('[data-next-state]')?.dataset.nextState");
      assert.equal(await browser.evaluate(field + ".dataset.nextPrompt"), "check the tests", "worker state: " + outcome);
      assert.deepEqual((await control.answer({ entries: 8 }, ctx)).answers.map(a => a.text), ["chat reply"]);
    }, context);
    await browser.size(PHONE);
    await page.open(path);
    await browser.wait(section + "?.querySelector('[data-providers-thinking]')");
    assert.match(await row(), /faux-thinking/);
    assert.match(await row(), /high/i);
    assert.ok(await browser.evaluate("document.body.scrollWidth <= window.innerWidth"));
    await browser.click("[data-next-follow]");
    await browser.wait(section + "?.querySelector('[data-next-thinking]')");
    assert.match(await row(), /High/i);
    assert.deepEqual(browser.errors, []);
  } catch (error) {
    console.log((await browser.evaluate<string>("document.body.innerText")).slice(0,480), browser.errors.slice(-3));
    throw error;
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
