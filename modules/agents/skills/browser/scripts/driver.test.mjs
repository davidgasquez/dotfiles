import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createDriver, DriverError } from './driver.mjs';

function fixture(url = 'https://example.test/a?token=hidden#private') {
  const calls = [];
  const pages = [];
  const record = kind => async (...args) => { calls.push([kind, ...args]); };
  function add(url) {
    const page = Object.assign(new EventEmitter(), {
      url: () => url, title: async () => `Example ${url}`, isClosed: () => false,
      tree: [{ role: 'button', name: 'Save', ref: 'e2' }],
      ariaSnapshotJSON: async () => page.tree,
      frames: () => [page, ...page.children], children: [],
      locator: selector => ({ page, selector, all: async () => [], count: async () => Number(!!page.sensitive) }),
      getByRef: ref => Object.fromEntries(['click', 'hover', 'press', 'fill', 'selectOption'].map(k => [k, record(`${ref}.${k}`)])),
      getByText: text => ({ first: () => ({ waitFor: record(`wait:${text}`) }) }),
      keyboard: { press: record('press') }, mouse: { wheel: record('wheel') }, goBack: record('back'),
      goto: async destination => { url = destination; page.emit('framenavigated'); },
      screenshot: async options => { calls.push(options); return Buffer.from('JPEG'); },
    });
    pages.push(page);
    return page;
  }
  const tab = add(url);
  const context = { pages: () => pages, newPage: async () => add('about:blank') };
  const driver = createDriver(context);
  return { ...driver, tab, pages, context, add, calls };
}

test('only shared, regular tabs have stable opaque IDs and bounded, sanitized metadata', async () => {
  const f = fixture();
  f.add('chrome://settings');
  f.add('https://user:password@example.test');
  const blank = f.add('about:blank');
  blank.title = async () => 'x '.repeat(400);
  const tabs = await f.tabs();
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0].url, 'https://example.test');
  assert.equal(tabs[1].url, 'about:blank');
  assert.ok(tabs[1].title.length <= 160);
  assert.doesNotMatch(JSON.stringify(tabs), /hidden|private|password/);
  f.pages.reverse();
  assert.deepEqual(await f.tabs(), tabs.reverse());
});

test('snapshot keeps prose, labels, frame refs and states, never raw values, links or editor children', async () => {
  const f = fixture();
  const [tab] = await f.tabs();
  f.tab.tree = [{ role: 'generic', children: [
    'Ordinary page text', { role: 'text', text: 'Some more prose' },
    { role: 'textbox', ref: 'e2', name: 'Password', text: 'secret1' },
    { role: 'textbox', ref: 'e3', name: 'OTP', children: ['secret2'] },
    { role: 'generic', ref: 'e4', children: [{ role: 'paragraph', text: 'secret3' }] },
    { role: 'iframe', baseURI: 'secret4', children: [{ role: 'link', url: '/?secret5', ref: 'f1e2', name: 'Follow' }] },
    { role: 'checkbox', name: 'Accept', checked: true }, { role: 'generic', ref: 'e7', text: 'secret6' },
  ] }];
  f.tab.locator = () => ({ all: async () => [{ ariaSnapshotJSON: async () => [{ ref: 'e4' }, { ref: 'e8', text: 'secret6' }] }] });
  const { text } = await f.inspect(tab);
  assert.match(text, /Ordinary page text\nSome more prose/);
  assert.match(text, /Password/);
  assert.match(text, /f1e2/);
  assert.match(text, /Accept checked/);
  assert.doesNotMatch(text, /secret/);
  const found = await f.inspect({ ...tab, find: 'foLL' });
  assert.doesNotMatch(found.text, /Ordinary/);
  await assert.rejects(f.act({ ...tab, ...found, action: { kind: 'click', ref: 'e2' } }), DriverError);
  await f.act({ ...tab, ...found, action: { kind: 'click', ref: 'f1e2' } });
  assert.equal(f.calls[0][0], 'f1e2.click');
});

test('cursor pages cover even a huge text node without omissions', async () => {
  const f = fixture();
  const [tab] = await f.tabs();
  const prose = 'abc '.repeat(9000).trim();
  f.tab.tree = [{ role: 'text', text: prose }, ...f.tab.tree];
  let cursor = 0, text = '';
  do {
    const result = await f.inspect({ ...tab, cursor });
    assert.ok(result.text.length <= 12000);
    text += result.text;
    assert.ok(result.next === undefined || result.next > cursor);
    cursor = result.next;
  } while (cursor !== undefined);
  assert.equal(text, `${prose}\n[ref=e2] button Save\n`);
  await assert.rejects(f.inspect({ ...tab, cursor: -1 }), DriverError);
});

test('snapshot is bound to the shared page, latest inspection and document; never retarget or replay', async () => {
  const f = fixture();
  f.add('https://example.test');
  const [one, two] = await f.tabs();
  const request = { ...one, ...await f.inspect(one), action: { kind: 'click', ref: 'e2' } };
  await f.inspect(two);
  await assert.rejects(f.act({ ...request, ...two }), DriverError);
  await f.inspect(one);
  await assert.rejects(f.act(request), DriverError);
  Object.assign(request, await f.inspect(one));
  f.tab.emit('framenavigated');
  await assert.rejects(f.act(request), DriverError);
  Object.assign(request, await f.inspect(one));
  f.tab.tree[0].name = 'A different action';
  await assert.rejects(f.act(request), DriverError);
  Object.assign(request, await f.inspect(one));
  await f.act(request);
  await assert.rejects(f.act(request), DriverError);
  Object.assign(request, await f.inspect(one));
  f.pages.shift();
  await assert.rejects(f.act(request), DriverError);
  await assert.rejects(f.screenshot(one), DriverError);
  assert.equal(f.calls.length, 1);
});

test('rejects unsafe actions before opening or navigating, including private links and shortcut keys', async () => {
  const f = fixture();
  f.tab.tree = [{ role: 'link', ref: 'e1', name: 'Settings', url: 'chrome://settings/' }];
  const [tab] = await f.tabs();
  const run = async action => f.act({ ...tab, ...await f.inspect(tab), action });
  for (const url of ['file:///etc/passwd', 'javascript:alert(0)', 'data:text/plain,x', 'chrome://settings/', 'https://a:b@example.test']) {
    for (const kind of ['new', 'navigate']) await assert.rejects(run({ kind, url }), DriverError);
  }
  await assert.rejects(run({ kind: 'click', ref: 'e1' }), DriverError);
  await assert.rejects(run({ kind: 'press', key: 'Control+L' }), DriverError);
  assert.equal(f.pages.length, 1);
  assert.deepEqual(f.calls, []);
});

test('a blank group can open a fresh tab, then dispatch typed actions to the intended targets', async () => {
  const f = fixture('about:blank');
  const [blank] = await f.tabs();
  await f.act({ ...blank, ...await f.inspect(blank), action: { kind: 'new', url: 'https://example.test' } });
  const [, tab] = await f.tabs();
  assert.equal(tab.url, 'https://example.test');
  assert.equal(f.tab.url(), 'about:blank');
  for (const action of [
    { kind: 'navigate', url: 'https://example.test/next' }, { kind: 'back' }, { kind: 'hover', ref: 'e2' },
    { kind: 'fill', ref: 'e2', value: 'sample' }, { kind: 'select', ref: 'e2', value: 'test' },
    { kind: 'press', ref: 'e2', key: 'Enter' }, { kind: 'press', key: 'Tab' }, { kind: 'scroll', dy: -100 }, { kind: 'wait', text: 'complete' },
  ]) await f.act({ ...tab, ...await f.inspect(tab), action });
  assert.deepEqual(f.calls.map(c => c[0]), ['back', 'e2.hover', 'e2.fill', 'e2.selectOption', 'e2.press', 'press', 'wheel', 'wait:complete']);
});

test('screenshots mask every frame, return viewport JPEG Buffers directly and refuse sensitive screens and navigation races', async () => {
  const f = fixture();
  const [tab] = await f.tabs();
  const child = fixture().tab;
  f.tab.children.push(child);
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  f.tab.screenshot = async options => { f.calls.push(options); return bytes; };
  assert.strictEqual(await f.screenshot(tab), bytes);
  const [options] = f.calls;
  assert.equal(options.type, 'jpeg');
  assert.equal(options.fullPage, false);
  assert.deepEqual(options.mask.map(m => m.page), [f.tab, child]);
  for (const mask of options.mask) assert.match(mask.selector, /input.*textarea.*contenteditable/);
  child.sensitive = true;
  await assert.rejects(f.screenshot(tab), DriverError);
  child.sensitive = false;
  f.tab.screenshot = async () => { f.tab.emit('framenavigated'); return Buffer.from('wrong'); };
  await assert.rejects(f.screenshot(tab), DriverError);
});

test('cleanup only closes owned tabs and their popups still in the group', async () => {
  const f = fixture('about:blank');
  const closed = [];
  const popup = f.add('https://example.test/popup');
  f.tab.emit('popup', popup);
  f.add('https://example.test/personal');
  const keep = f.add('https://example.test/keep');
  f.tab.emit('popup', keep);
  for (const page of f.pages) page.close = async () => { closed.push(page); };
  f.pages.pop(); // moved out before disconnect
  assert.equal(await f.cleanup(), true);
  assert.deepEqual(closed, [f.tab, popup]);
});

test('detached editors do not hide unrelated controls; visible editors must be masked', async () => {
  const f = fixture();
  const [tab] = await f.tabs();
  let visible = false, budget;
  const gone = {
    ariaSnapshotJSON: async ({ timeout }) => { budget = timeout; throw new Error('detached'); },
    isVisible: async () => visible,
  };
  const editor = { ariaSnapshotJSON: async () => [{ role: 'generic', ref: 'e3', text: 'Save' }] };
  f.tab.locator = () => ({ all: async () => [gone, editor] });
  f.tab.tree.unshift({ role: 'generic', ref: 'e3', text: 'Save' });
  f.tab.tree.push({ role: 'generic', cursor: 'pointer', ref: 'e4', text: 'Save' });
  const result = await f.inspect(tab);
  assert.ok(budget > 0 && budget <= 500);
  assert.equal(result.text, '[ref=e3] textbox\n[ref=e2] button Save\n[ref=e4] Save\n');
  await f.act({ ...tab, ...result, action: { kind: 'click', ref: 'e2' } });
  visible = true;
  await assert.rejects(f.inspect(tab), /mask/);
});

test('new tab failure does not leak tabs or block later creation and cleanup', async () => {
  const f = fixture();
  const [tab] = await f.tabs();
  const open = async () => f.act({ ...tab, ...await f.inspect(tab), action: { kind: 'new', url: 'https://example.test' } });
  f.context.newPage = async () => { throw new Error('creation failed'); };
  await assert.rejects(open(), /creation failed/);
  assert.equal(await f.cleanup(), true);
  const moved = fixture('about:blank').tab;
  f.context.newPage = async () => moved;
  await assert.rejects(open(), /no longer shared/);
  assert.equal(moved.url(), 'about:blank');
  f.context.newPage = async () => {
    const next = f.add('about:blank');
    next.goto = async () => { next.url = () => 'chrome://settings/'; };
    next.close = async () => { f.pages.splice(f.pages.indexOf(next), 1); };
    return next;
  };
  await assert.rejects(open(), /regular HTTP/);
  assert.deepEqual(f.pages, [f.tab]);
});

test('screenshots refuse sensitive URL variants including inside frames', async () => {
  const f = fixture();
  const [tab] = await f.tabs();
  for (const path of ['user_login', 'sign_in', 'SignInV2', 'checkout2', 'reset%5Fpassword', 'enter_otp', 'verifyOTP', 'payment_step', 'account-mfa']) {
    f.tab.children = [fixture('https://example.test/' + path).tab];
    await assert.rejects(f.screenshot(tab), /Screenshots are disabled/);
  }
  assert.deepEqual(f.calls, []);
});

test('hung titles and untargeted key and wheel events have local deadlines', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  f.tab.title = hang;
  const tabs = f.tabs();
  t.mock.timers.tick(1000);
  const [tab] = await tabs;
  assert.equal(tab.title, '');
  f.tab.keyboard.press = f.tab.mouse.wheel = hang;
  for (const action of [{ kind: 'press', key: 'Tab' }, { kind: 'scroll', dy: 100 }]) {
    const pending = f.act({ ...tab, ...await f.inspect(tab), action });
    t.mock.timers.tick(8000);
    await assert.rejects(pending, /timed out/);
  }
});

// Drain pending Playwright continuations before advancing the mock clock.
const flush = () => new Promise(resolve => setImmediate(resolve));
const hang = () => new Promise(() => {});

test('editor and screenshot scans fail closed and share deadlines across frames', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture();
  const [tab] = await f.tabs();
  f.tab.ariaSnapshotJSON = async () => { f.calls.push('snapshot'); return f.tab.tree; };
  const detached = { ariaSnapshotJSON: async () => { throw Error('detached'); }, isVisible: hang };
  f.tab.locator = () => ({ all: async () => [detached] });
  const visible = f.inspect(tab);
  await flush();
  t.mock.timers.tick(300);
  await assert.rejects(visible, /Editor scan timed out/);

  const child = fixture().tab;
  f.tab.children = [child];
  child.locator = () => ({ all: hang, count: hang });
  for (const [run, method, ms] of [[f.inspect, 'all', 3000], [f.screenshot, 'count', 8000]]) {
    const slow = Promise.withResolvers();
    f.tab.locator = () => ({ [method]: () => slow.promise });
    const pending = run(tab);
    t.mock.timers.tick(ms - 100);
    slow.resolve(method === 'all' ? [] : 0);
    await flush();
    t.mock.timers.tick(100);
    await assert.rejects(pending, /timed out/);
  }
  assert.deepEqual(f.calls, []);

  f.tab.children = [];
  f.tab.locator = () => ({ count: async () => { t.mock.timers.tick(250); return 0; } });
  await f.screenshot(tab);
  assert.equal(f.calls[0].timeout, 7750);
});

async function pendingTab(f, tab) {
  const request = Promise.withResolvers();
  f.context.newPage = () => request.promise;
  const view = await f.inspect(tab);
  const opening = f.act({ ...tab, ...view, action: { kind: 'new', url: 'https://example.test' } });
  return { ...request, opening, view };
}

test('cleanup waits briefly for new tabs, never navigating a late result or closing a personal tab', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture('about:blank');
  const closed = [];
  f.add('https://example.test/personal');
  for (const page of f.pages) page.close = async () => { closed.push(page); };
  const [blank, personal] = await f.tabs();
  const first = await pendingTab(f, blank);
  t.mock.timers.tick(8000);
  await assert.rejects(first.opening, /timed out/);
  await assert.rejects(f.act({ ...blank, ...first.view, action: { kind: 'back' } }), /Stale snapshot/);
  const cleaning = f.cleanup();
  t.mock.timers.tick(1000);
  assert.equal(await cleaning, false);
  assert.deepEqual(closed, [f.tab]);

  const late = f.add('about:blank');
  late.close = async () => { closed.push(late); };
  first.resolve(late);
  await flush();
  assert.equal(late.url(), 'about:blank');
  assert.deepEqual(closed, [f.tab, late]);

  const concurrent = await pendingTab(f, personal);
  const cleanup = f.cleanup();
  const tab = f.add('about:blank');
  tab.close = async () => { closed.push(tab); };
  concurrent.resolve(tab);
  await assert.rejects(concurrent.opening, DriverError);
  assert.equal(await cleanup, true);
  assert.equal(tab.url(), 'about:blank');
  assert.deepEqual(closed, [f.tab, late, tab]);
});

test('late tab cleanup retries failed closes and skips tabs moved out of the group', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  const [personal] = await f.tabs();
  const expired = async () => {
    const request = await pendingTab(f, personal);
    t.mock.timers.tick(8000);
    await assert.rejects(request.opening, /timed out/);
    return request;
  };
  (await expired()).reject(Error('disconnected'));
  assert.equal(await f.cleanup(), true);

  const quick = await expired();
  const tab = f.add('about:blank');
  const close = t.mock.fn(async () => {});
  tab.close = close;
  quick.resolve(tab);
  assert.equal(await f.cleanup(), true);
  assert.equal(close.mock.callCount(), 1);

  const retry = await expired();
  const flaky = f.add('about:blank');
  let attempts = 0;
  flaky.close = async () => { if (++attempts === 1) throw Error('busy'); };
  retry.resolve(flaky);
  await flush();
  assert.equal(attempts, 1);
  assert.equal(await f.cleanup(), true);
  assert.equal(attempts, 2);

  const moved = await expired();
  const detached = f.add('about:blank');
  detached.close = close;
  f.pages.pop();
  moved.resolve(detached);
  assert.equal(await f.cleanup(), true);
  assert.equal(close.mock.callCount(), 1);

  const stuck = await expired();
  const hanging = f.add('about:blank');
  hanging.close = hang;
  stuck.resolve(hanging);
  await flush();
  const cleaning = f.cleanup();
  t.mock.timers.tick(3000);
  assert.equal(await cleaning, false);
});
