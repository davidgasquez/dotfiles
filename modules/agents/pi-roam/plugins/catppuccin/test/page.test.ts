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
    await browser.wait(`document.querySelector('[data-account] [data-person-initial]')`);
    assert.ok(await browser.evaluate(`(() => {
      const account = document.querySelector('[data-account]');
      const connection = document.querySelector('[data-title-bar] output');
      connection.setAttribute('data-connection', 'offline');
      const box = account.getBoundingClientRect();
      connection.removeAttribute('data-connection');
      return box.width === box.height && box.width > 0;
    })()`), 'the offline indicator cannot stretch the avatar');
    const home = await browser.box('[data-coding-pi-mark]');
    const search = await browser.box('[data-command-menu-button]');
    assert.ok(home.y > search.y, 'footer links remain below the rail in tab order');
    // Simulate the focus guard that the open menu adds between trigger and input.
    assert.equal(await browser.evaluate(`(() => {
      const footer = document.createElement('div');
      footer.setAttribute('data-composer-footer', '');
      footer.innerHTML = '<button data-providers-thinking></button><span></span><input value="high">';
      document.body.append(footer);
      const bars = getComputedStyle(footer.firstChild).getPropertyValue('--bars');
      footer.remove();
      return bars.trim();
    })()`), '4');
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
    const chip = `document.querySelector('[data-coding-here-share]')`;
    // A Private lock arriving on the same button must move Share back into the dock.
    await browser.evaluate(`${chip}.insertAdjacentHTML("afterbegin", '<span data-coding-here-glyph="lock"></span>')`);
    await browser.wait(`!${solo} && ${chip}?.checkVisibility()`);
    await browser.evaluate(`${chip}.querySelector('[data-coding-here-glyph="lock"]').remove()`);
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
