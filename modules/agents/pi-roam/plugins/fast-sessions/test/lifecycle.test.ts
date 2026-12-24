import assert from 'node:assert/strict';
import { join } from 'node:path';
import { it } from 'node:test';
import { BACKGROUND_CONTEXT, type Context, withAbortSignal, withTicks, Workspace } from '@earendil-works/pi-roam/v1';
import { CodingApp } from '@earendil-works/pi-roam/v1/coding';
import { makeWorkspace, Things } from '@earendil-works/pi-roam/v1/server';
import { SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { BROWSER_SKIP, DESKTOP, type OpenedPage, openPage, owner, person } from '@earendil-works/pi-roam/v1/testing';
import { messages } from '@earendil-works/pi-roam/v1/transcript';
import { timing } from '../policy.ts';

const options = { plugins: [join(import.meta.dirname, '..')], viewport: DESKTOP };
const browserTest = { skip: BROWSER_SKIP, timeout: 60_000 };

function createSession(page: OpenedPage, ctx: Context) {
  return page.server.host.root(async root => {
    const things = await root.get(Things, {});
    const workspace = await things.pi({}, root);
    const made = await makeWorkspace(things, SessionWorkspace, {
      workspace, name: 'Visit', input: {}, by: { kind: 'person', person: page.as.person },
    }, root);
    return { workspace, session: made.workspace };
  }, ctx);
}

it('prewarms a never-visited transcript offscreen and follows archive and restore', browserTest, async t => {
  const ctx = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
  const page = await openPage({ ...options, as: owner }, ctx);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server } = page;
  // The missing synthetic run appears only after the empty transcript's
  // snapshot arrives, not merely when the worker or the feed becomes ready.
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    const fragments = [], create = document.createDocumentFragment.bind(document);
    document.createDocumentFragment = () => {
      const fragment = create(); fragments.push(fragment); return fragment;
    };
    window.warm = () => fragments.some(f => f.querySelector('[data-transcript-steps]')?.textContent === ${JSON.stringify(messages.in(undefined)('runGone'))});
  ` });
  await page.open(`/?app=${CodingApp}`);
  const { workspace, session } = await createSession(page, ctx);
  const archive = (archived: boolean) => server.host.root(async root => {
    const parent = await root.get(Workspace, { workspace });
    await withTicks(parent, 'move')!.archiveWorkspace({ workspace: session, archived }, root);
  }, ctx);
  await browser.wait(`warm()`);
  await archive(true);
  await browser.wait(`!warm()`);
  await archive(false);
  await browser.wait(`warm()`);
  assert.equal(await browser.evaluate(`document.querySelector('[data-transcript-steps], [data-transcript-scroller]')`), null);
  await browser.evaluate(`
    window.loadedCold = false;
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.matches?.('[data-transcript-loading]') || node.querySelector?.('[data-transcript-loading]')) loadedCold = true;
      }
    }).observe(document.body, { childList: true, subtree: true });
  `);
  await browser.click(`[data-coding-row="${session}"]`);
  await browser.wait(`document.querySelector('[data-transcript-scroller]')`);
  assert.equal(await browser.evaluate('loadedCold'), false);
  assert.deepEqual(browser.errors, []);
  assert.deepEqual(server.errors, []);
});

it('cancels abandoned hover and retains a non-owner visit across Settings', browserTest, async t => {
  const ctx = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
  const page = await openPage({ ...options, as: async (server, context) => {
    const pi = await server.host.root(async root => (await root.get(Things, {})).pi({}, root), context);
    return person(server, { name: 'Guest', in: [pi] }, context);
  } }, ctx);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser, server } = page;
  const { session } = await createSession(page, ctx);
  await page.open(`/?app=${CodingApp}`);
  const link = `[data-coding-row="${session}"]`;
  await browser.wait(`document.querySelector('${link}')`);
  // Observe timers rather than sleeping past Pi's normal 30s reference linger.
  assert.deepEqual(await browser.evaluate(`(() => {
    const start = window.setTimeout, stop = window.clearTimeout, timers = new Map();
    window.setTimeout = (fn, ms, ...args) => {
      const id = start(fn, ms, ...args); timers.set(id, ms); return id;
    };
    window.clearTimeout = id => { timers.delete(id); stop(id); };
    window.retaining = () => [...timers.values()].some(ms => ms > ${timing.recent - 1000} && ms <= ${timing.recent});
    const row = document.querySelector('${link}');
    function pointer(type) {
      row.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
      return [...timers.values()].includes(${timing.hover});
    }
    return [pointer('pointerover'), pointer('pointerout')];
  })()`), [true, false]);
  await browser.click(link);
  await browser.wait(`document.querySelector('[data-transcript-scroller]')`);
  // Both share the session's workspace path. Inbox keeps Coding; Settings leaves it.
  for (const suffix of [`/-/~inbox?app=${CodingApp}`, '/settings']) {
    await browser.evaluate(`(() => {
      const a = document.createElement('a');
      a.href = location.pathname + '${suffix}'; document.body.append(a); a.click(); a.remove();
    })()`);
    await browser.wait(`!document.querySelector('[data-transcript-scroller]') && retaining()`);
    await browser.back();
    await browser.wait(`document.querySelector('[data-transcript-scroller]') && !retaining()`);
  }
  assert.deepEqual(browser.errors, []);
  assert.deepEqual(server.errors, []);
});
