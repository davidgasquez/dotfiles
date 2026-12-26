import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, openPage, owner } from "@earendil-works/pi-roam/v1/testing";

it("lets the owner copy and revoke a Grok header, then request a ChatGPT code", { skip: BROWSER_SKIP }, async t => {
  const page = await openPage({ plugins: [import.meta.dirname + "/.."], as: owner, viewport: DESKTOP }, ctx);
  t.after(() => page.close(ctx));
  const { browser, server } = page;
  const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
  await page.open(`/w/${pi}/settings`);
  await browser.wait(`document.querySelector("[data-delegates]")`);
  await browser.evaluate(`document.querySelector("[data-delegates]").scrollIntoView({block:"center"}); true`);
  await browser.wait(`document.querySelector("[data-delegates]").getBoundingClientRect().bottom < innerHeight`);
  await browser.click("[data-delegates]");
  await browser.wait(`document.querySelector('[data-pair="Grok Bot"]:not(:disabled)')`);
  await browser.click('[data-pair="Grok Bot"]');
  await browser.wait(`document.body.innerText.includes('Authorization header')`);
  assert.ok(await browser.evaluate(`document.body.innerText.includes('/x/david.delegates/mcp')`));
  assert.equal(await browser.evaluate(`document.body.innerText.includes('dlg_')`), false);
  // Check the header without ever writing a test secret to the system clipboard.
  await browser.evaluate(`Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: async value => { window.headerOK = /^Bearer dlg_[\\w-]{43}$/.test(value); }
  }, configurable: true }); true`);
  await browser.click('[aria-label="Copy credential"]');
  await browser.wait("window.headerOK === true");
  const revoke = `Array.from(document.querySelectorAll('button')).filter(b => b.innerText === 'Revoke')`;
  await browser.evaluate(`${revoke}[0].click(); true`);
  await browser.wait(`${revoke}.length === 2`);
  await browser.evaluate(`${revoke}[1].click(); true`);
  await browser.wait(`document.querySelector('[data-pair="Grok Bot"]:not(:disabled)')`);
  await browser.click('[data-pair="ChatGPT"]');
  await browser.wait(`document.body.innerText.includes('Pairing code')`);
  assert.deepEqual(browser.errors, []);
  assert.deepEqual(server.errors, []);
});
