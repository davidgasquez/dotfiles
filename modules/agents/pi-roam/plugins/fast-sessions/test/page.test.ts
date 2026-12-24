import assert from 'node:assert/strict';
import { join } from 'node:path';
import { it } from 'node:test';
import { AssistantEntry, BACKGROUND_CONTEXT, sessionOf, UserEntry, withAbortSignal } from '@earendil-works/pi-roam/v1';
import { makeWorkspace, Things } from '@earendil-works/pi-roam/v1/server';
import { SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { BROWSER_SKIP, DESKTOP, openPage, owner } from '@earendil-works/pi-roam/v1/testing';
import { History } from '../../duplicate-session/plugin.ts';

it('opens a bounded tail, draws history on scroll and fills a viewport of short messages', {
  skip: BROWSER_SKIP, timeout: 60000,
}, async t => {
  const ctx = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: ['fast-sessions', 'duplicate-session', 'catppuccin'].map(name => join(import.meta.dirname, '../..', name)),
    as: owner, viewport: DESKTOP, colorScheme: 'dark',
  }, ctx);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server } = page;
  const [long, short] = await server.host.root(async root => {
    const things = await root.get(Things, {});
    const workspace = await things.pi({}, root);
    // Use Duplicate's server-only import on a fresh test session, without a model or network requests.
    async function seed(name: string, count: number, body: string) {
      const made = await makeWorkspace(things, SessionWorkspace, {
        workspace, name, input: {}, by: { kind: 'person', person: page.as.person },
      }, root);
      const session = sessionOf(made.workspace);
      const start = Date.now() - count;
      const entries = Array.from({ length: count }, (_, i) => {
        const timestamp = start + i;
        const content = [{ type: 'text', text: `${name} ${i}` + (i % 2 ? body : '') }];
        return i % 2 ? {
          id: i + 1, kind: AssistantEntry.kind, model: [{
            role: 'assistant', timestamp, content, stopReason: 'stop', api: 'test', provider: 'test', model: 'test',
            usage: { totalTokens: 1, input: 1, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
          }],
        } : { id: i + 1, kind: UserEntry.kind, model: [{ role: 'user', timestamp, content }] };
      });
      await (await root.get(History, { session })).seed({ entries }, root);
      return session;
    }
    const code = '\n\n```ts\n' + 'const value = x + 5;\n'.repeat(48) + '```';
    return [await seed('Long', 1000, code), await seed('Short', 60, '')] as const;
  }, ctx);

  await page.open('/?app=pi.coding.app');
  const scroller = '[data-transcript-scroller]';
  const list = `document.querySelector('${scroller}')`;
  const rows = `${list}.querySelectorAll('[data-row-key]')`;
  async function open(id: string, latest: string) {
    await browser.click(`[data-coding-row="${id}"]`);
    await browser.wait(`${list}?.textContent.includes('${latest}')`);
    await browser.wait(`${list}.scrollHeight > ${list}.clientHeight && ${list}.scrollHeight - ${list}.clientHeight - ${list}.scrollTop < 2`);
    assert.equal(await browser.evaluate(`document.querySelectorAll('${scroller}').length`), 1);
    return browser.evaluate<number>(`${rows}.length`);
  }
  // Check work, not wall-clock milliseconds: CI machines vary. Include the history edge.
  assert.ok(await open(short, 'Short 59') > 5);
  const editor = '[data-main-foot] [data-message]';
  const draft = 'A draft that stays in the short conversation';
  await browser.type(editor, draft);
  await browser.wait(`document.querySelector('${editor}')?.textContent.includes('${draft}')`);
  const initial = await open(long, 'Long 999');
  assert.ok(!(await browser.text(editor)).includes(draft));
  // Let the native list choose its window. Test that earlier history is
  // deferred, not a particular release's row or page size.
  assert.ok(initial < 100, `mounted ${initial} rows on open`);
  const box = await browser.box(scroller);
  const distance = await browser.evaluate<number>(`${list}.scrollTop`);
  await browser.call('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: box.x + box.width / 2, y: box.y + box.height / 2, deltaX: 0, deltaY: -Math.max(1, distance - box.height),
  });
  await browser.wait(`${rows}.length > ${initial}`);
  await browser.click('[data-transcript-to-end][data-shown] button');
  await browser.wait(`!document.querySelector('[data-transcript-to-end][data-shown]')`);
  await open(short, 'Short 59');
  await browser.wait(`document.querySelector('${editor}')?.textContent.includes('${draft}')`);
  assert.ok(await open(long, 'Long 999') <= initial);
  assert.deepEqual(browser.errors, []);
  assert.deepEqual(server.errors, []);
});
