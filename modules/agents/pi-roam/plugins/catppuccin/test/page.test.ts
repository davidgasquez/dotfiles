import assert from 'node:assert/strict';
import { join } from 'node:path';
import { it } from 'node:test';
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/pi-roam/v1';
import { makeWorkspace, Things } from '@earendil-works/pi-roam/v1/server';
import { SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { BROWSER_SKIP, DESKTOP, openPage, owner } from '@earendil-works/pi-roam/v1/testing';

it('keeps focus when archiving a pin and restores the solo header after grouping tabs', { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [join(import.meta.dirname, '..')], as: owner, viewport: DESKTOP, colorScheme: 'dark',
  }, context);
  const { browser, server } = page;
  try {
    const { first, second, other } = await server.host.root(async ctx => {
      const things = await ctx.get(Things, {});
      const workspace = await things.pi({}, ctx);
      const make = async (name: string) => (await makeWorkspace(things, SessionWorkspace, {
        workspace, name, input: {}, by: { kind: 'person', person: page.as.person },
      }, ctx)).workspace;
      return { first: await make('First'), second: await make('Second'), other: await make('Other') };
    }, context);
    await page.open('/?app=pi.coding.app');
    const row = (id: string) => `[data-coding-row="${id}"]`;
    const pin = (id: string) => `[data-coding-pinned-item="${id}"]`;
    for (const id of [first, second]) {
      await browser.click(`[data-coding-item]:has(${row(id)}) [data-coding-more]`);
      await browser.click('[data-coding-action="pi.coding.pin"]');
      await browser.wait(`document.querySelector('${pin(id)}')`);
    }
    await browser.evaluate(`document.querySelector('${row(first)}').focus()`);
    const archive = `document.querySelector('${pin(first)} [data-ctp-archive]')`;
    await browser.wait(archive);
    await browser.evaluate(`${archive}.focus()`);
    await browser.enter();
    await browser.wait(`!document.querySelector('${pin(first)}')`);
    await browser.wait(`document.activeElement.matches('${row(second)}')`);
    await browser.wait(`document.querySelector('${pin(second)} [data-ctp-archive]')`);

    await browser.click(row(other));
    const solo = `document.querySelector('[data-pane-solo="transcript"] [data-ctp-invite]')`;
    await browser.wait(solo);
    await browser.click('[data-coding-add]');
    await browser.click('[data-coding-add-item="pi.files.pane"]');
    const info = '[data-pane-tab]:has([data-pane-close]) [role="tab"]';
    await browser.settled(info);
    const chat = await browser.box('[data-pane-tab="transcript"]');
    await browser.drag(info, chat.x + chat.width / 2, chat.y + chat.height / 2);
    await browser.wait(`document.querySelector('[data-pane-tabs]:not([data-pane-solo]) [data-pane-close]')`);
    await browser.wait(`!document.querySelector('[data-ctp-path], [data-ctp-invite]')`);
    await browser.click('[data-pane-close]');
    await browser.wait(`${solo}?.checkVisibility() && document.querySelector('[data-ctp-path] bdi')?.textContent === 'Other'`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(BACKGROUND_CONTEXT);
  }
});
