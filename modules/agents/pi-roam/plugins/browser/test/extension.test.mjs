import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/pi-roam/v1';
import { Channel } from '../channel.ts';
import { groupName } from "../group.ts";

// Linux Chromium, the unpacked Web Store extension, and a disposable profile only.
const extension = process.env.PLAYWRIGHT_EXTENSION_DIR;
const id = 'mmlmfjhmonkocbjadbfplnigmagldckm';
test('pairing needs no approval; disconnect closes Pi tabs but keeps a shared draft', {
  skip: !extension || !process.env.CHROMIUM_BIN, timeout: 40_000,
}, async t => {
  const data = process.env.XDG_DATA_HOME || join(homedir(), '.local/share');
  const { chromium } = createRequire(import.meta.url)(join(data, 'pi-roam/playwright-core'));
  const root = await mkdtemp(join(tmpdir(), 'roam-extension-'));
  const userDataDir = join(root, 'profile');
  const chrome = join(root, 'chromium');
  const app = createServer((req, res) => {
    if (req.url === '/draft') res.setHeader('Set-Cookie', 'fixture=yes; HttpOnly; Path=/');
    res.setHeader('Content-Type', 'text/html');
    res.end(`<title>Fixture ${req.url}</title><h1>${req.headers.cookie === 'fixture=yes' ? 'Signed in' : 'Setup'}</h1>
      <button onclick="this.textContent='Saved'">Save</button>
      <script>if(location.pathname==='/draft')sessionStorage.draft='unsaved';document.body.append('draft='+sessionStorage.draft)</script>`);
  });
  const first = new Channel(join(import.meta.dirname, '../driver/main.mjs'));
  const second = new Channel(join(import.meta.dirname, '../driver/main.mjs'));
  let host;
  t.after(async () => {
    await Promise.all([first.close(), second.close()]);
    await host?.close();
    app.close();
    await rm(root, { recursive: true, force: true });
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${app.address().port}`;
  // --load-extension installs outside Extensions; mirror only the installation marker.
  await mkdir(join(userDataDir, 'Default/Extensions', id), { recursive: true });
  await writeFile(chrome, '#!/usr/bin/env bash\nexec "$CHROMIUM_BIN" --ozone-platform=headless --disable-sync --no-first-run --disable-background-networking --password-store=basic "$@"\n', { mode: 0o700 });
  host = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chrome, headless: false, chromiumSandbox: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${resolve(extension)}`, `--load-extension=${resolve(extension)}`],
  });
  await host.pages()[0].goto(`${url}/draft`);
  if (!host.serviceWorkers().length) await host.waitForEvent('serviceworker', { timeout: 5000 });
  const manage = await host.newPage();
  await manage.goto(`chrome-extension://${id}/manage.html`);
  const pairing = (await manage.locator('.auth-token-code').innerText()).split('=')[1];
  await manage.close();
  const args = { home: homedir(), chrome, userDataDir, group: groupName('00000000-0000-7000-8000-000000000038'), profile: 'Default' };
  await assert.rejects(first.call('connect', args, ctx), /not paired/);
  assert.equal(host.pages().length, 1);
  const [{ page }] = await first.call('connect', { ...args, pairing }, ctx);
  const inspect = () => first.call('inspect', { page }, ctx);
  await first.call('act', { page, snapshot: (await inspect()).snapshot, action: { kind: 'navigate', url: `${url}/demo` } }, ctx);
  const view = await inspect();
  assert.match(view.text, /Signed in/);
  assert.match(view.text, /draft=undefined/);
  const ref = view.text.match(/\[ref=(\w+)\] button Save/)[1];
  await first.call('act', { page, snapshot: view.snapshot, action: { kind: 'click', ref } }, ctx);
  assert.match((await inspect()).text, /Saved/);
  await first.call('act', { page, snapshot: (await inspect()).snapshot, action: { kind: 'new', url: `${url}/extra` } }, ctx);
  const pi = { port: app.address().port, hosts: ['pi.example'] };
  const [{ page: other }] = await second.call('connect', { ...args, pairing, group: 'two', pi }, ctx);
  const { snapshot } = await second.call('inspect', { page: other }, ctx);
  for (const blocked of [url, 'https://pi.example']) {
    await assert.rejects(second.call('act', {
      page: other, snapshot, action: { kind: 'new', url: blocked },
    }, ctx), /Pi page/);
  }
  await assert.rejects(first.call('inspect', { page: other }, ctx), /no longer shared/);
  // Simulate dragging a personal tab into Pi's group. It must not be closed.
  const worker = host.serviceWorkers()[0];
  const names = await worker.evaluate(async () => (await chrome.tabGroups.query({})).map(group => group.title));
  assert.ok(names.includes('Pi · Night Owl'));
  await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const draft = tabs.find(tab => tab.url.endsWith('/draft'));
    const groupId = tabs.find(tab => tab.url.endsWith('/demo')).groupId;
    await chrome.tabs.group({ groupId, tabIds: [draft.id] });
  });
  const draft = await waitForDraft();
  async function waitForDraft() {
    for (let i = 0; i < 50; i++) {
      const tabs = await first.call('connect', {}, ctx);
      const shared = tabs.find(tab => tab.title === 'Fixture /draft');
      if (shared) return shared.page;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('dragged tab not attached');
  }
  assert.match((await first.call('inspect', { page: draft }, ctx)).text, /draft=unsaved/);
  assert.equal(host.pages().length, 4);
  assert.equal(await first.close(), true);
  await second.call('inspect', { page: other }, ctx);
  assert.equal(await second.close(), true);
  await Promise.all(host.pages().filter(page => !page.url().endsWith("/draft")).map(page => page.waitForEvent("close", { timeout: 2000 })));
  assert.deepEqual(host.pages().map(page => page.url()), [`${url}/draft`]);
  assert.equal(await host.pages()[0].evaluate(() => sessionStorage.draft), 'unsaved');
});

test('a lost extension transport while closing a Pi tab is not a successful cleanup', async t => {
  const root = await mkdtemp(join(tmpdir(), 'roam-fake-extension-'));
  const core = join(root, 'pi-roam/playwright-core');
  const profile = 'Default';
  const channel = new Channel(join(import.meta.dirname, '../driver/main.mjs'));
  const previous = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previous;
    await channel.close();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, profile, 'Extensions', id), { recursive: true });
  await writeFile(join(root, 'SingletonSocket'), '');
  await mkdir(core, { recursive: true });
  await writeFile(join(core, 'package.json'), '{}');
  await writeFile(join(core, 'index.js'), `
    const { EventEmitter } = require('node:events');
    exports.chromium = { connectOverCDP: async () => {
      const browser = new EventEmitter();
      const page = Object.assign(new EventEmitter(), {
        url: () => 'about:blank', title: async () => '', frames: () => [], isClosed: () => false,
        close: async () => { browser.emit('disconnected'); },
      });
      browser.contexts = () => [{ pages: () => [page] }];
      return browser;
    } };
  `);
  const pages = await channel.call('connect', { chrome: process.execPath, userDataDir: root, profile, pairing: 'fixture' }, ctx);
  assert.equal(pages.length, 1);
  assert.equal(await channel.close(), false);
});
