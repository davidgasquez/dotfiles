import assert from 'node:assert/strict';
import { it } from 'node:test';
import { BACKGROUND_CONTEXT, sessionOf, uuidv7, withAbortSignal } from '@earendil-works/pi-roam/v1';
import { WidgetKind } from '@earendil-works/pi-roam/v1/html-widgets';
import { makeThing, makeWorkspace, thingIdFor, Things } from '@earendil-works/pi-roam/v1/server';
import { SessionControl, SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { BROWSER_SKIP, DESKTOP, ids, openPage, owner, TEST_MODEL_PROVIDER, testModelProvider } from '@earendil-works/pi-roam/v1/testing';

it('keeps quoted examples as code and replaces a spent widget URL', { skip: BROWSER_SKIP, timeout: 60000 }, async t => {
  const context = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [import.meta.dirname + '/..', TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP,
  }, context);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { server, browser, as } = page;
  const workspace = await server.host.root(async ctx => (await ctx.get(Things, {})).pi({}, ctx), context);
  const key = 'example';
  const fence = '```widget\n' + thingIdFor(workspace, WidgetKind, key) + '@1\n```';
  const quoted = fence.split('\n').map(line => '> ' + line).join('\n');
  const provider = await testModelProvider(server, { by: as, workspace, script: [quoted + '\n\n' + fence] }, context);
  const session = await server.host.root(async ctx => {
    const things = await ctx.get(Things, {});
    const by = { kind: 'person', person: as.person } as const;
    const made = await makeWorkspace(things, SessionWorkspace, {
      workspace, by, name: 'Widget demo', input: { model: { provider, model: ids.model('faux-1'), thinking: 'off' } },
    }, ctx);
    const session = sessionOf(made.workspace);
    await makeThing(things, WidgetKind, {
      workspace: session, by, key, name: 'Demo', input: { html: '<body style="height:123px;margin:0">Demo</body>' },
    }, ctx);
    const control = await ctx.get(SessionControl, { session });
    await control.send({ text: 'Show the example', requestId: uuidv7(), author: { ...by, name: as.name } }, ctx);
    return session;
  }, context);
  await page.open('/?app=pi.coding.app');
  await browser.click(`[data-coding-row="${session}"]`);
  const snippets = `document.querySelectorAll('[data-transcript-markdown] [data-code-snippet]')`;
  const frame = `${snippets}[1]?.querySelector('iframe')`;
  await browser.wait(`${frame}?.style.height === '123px'`);
  assert.equal(await browser.evaluate(`${snippets}[0].querySelector('iframe')`), null);
  // Re-navigating the iframe to its current URL consumes the same ticket again.
  await browser.evaluate(`{ const frame = ${frame}; window.oldWidget = frame; frame.src = frame.src; }`);
  await browser.wait(`${frame}?.style.height === '123px' && ${frame}.src !== window.oldWidget.src`);
  // Repeated navigation must stop before minting another URL. A deliberate retry reconnects.
  await browser.evaluate(`{ const frame = ${frame}; frame.src = frame.src; }`);
  await browser.wait(`!${frame} && ${snippets}[1].innerText.includes('Retry')`);
  await browser.evaluate(`[...${snippets}[1].querySelectorAll('button')].find(el => el.textContent === 'Retry').click()`);
  await browser.wait(`${frame}?.style.height === '123px'`);
  assert.deepEqual(browser.errors, []);
  assert.deepEqual(server.errors, []);
});
