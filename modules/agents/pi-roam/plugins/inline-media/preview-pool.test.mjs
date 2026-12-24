import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { DisplayURLs, PreviewPool } from './preview-pool.ts';

const blob = new Blob(['abcd']);
const info = { path: '/test.png', modified: 13, size: 4 };

test('keys isolate both Files access and requested path', () => {
  const p = new PreviewPool(), a = {}, b = {};
  assert.equal(p.key(a, '/a'), p.key(a, '/a'));
  assert.notEqual(p.key(a, '/a'), p.key(b, '/a'));
  assert.notEqual(p.key(a, '/a'), p.key(a, '/b'));
});

test('a duplicate joins; only the last release cancels; stale completion leaves the next operation intact', async () => {
  const p = new PreviewPool(), slow = Promise.withResolvers(), next = Promise.withResolvers();
  let signal;
  const first = p.join('a', s => { signal = s; return slow.promise; });
  const second = p.join('a', assert.fail);
  assert.equal(first.promise, second.promise);
  first.release(); first.release();
  assert.equal(signal.aborted, false);
  second.release();
  assert.equal(signal.aborted, true);
  const later = p.join('a', () => next.promise);
  slow.resolve(null);
  await first.promise;
  assert.equal(p.join('a', assert.fail).promise, later.promise);
  next.resolve(blob);
  assert.equal(await later.promise, blob);
});

test('a failed download is retryable', async () => {
  const p = new PreviewPool();
  await assert.rejects(p.join('a', async () => { throw Error('offline'); }).promise, /offline/);
  assert.equal(await p.join('a', async () => null).promise, null);
  assert.equal(await p.join('a', async () => blob).promise, blob);
});

test('changed file metadata invalidates; unstable downloads and oversized objects are not stored', () => {
  const p = new PreviewPool(4, 1000);
  for (const change of [{size: 3}, {modified: 17}, {path: '/other.png'}]) {
    p.store('a', info, blob);
    assert.equal(p.reuse('a', info), blob);
    assert.equal(p.reuse('a', {...info, ...change}), undefined);
    assert.equal(p.reuse('a', info), undefined);
  }
  p.store('a', {...info, size: 3}, blob);
  assert.equal(p.reuse('a', info), undefined);
  p.store('a', {...info, size: 5}, new Blob(['abcde']));
  assert.equal(p.reuse('a', {...info, size: 5}), undefined);
  p.store('a', {...info, modified: 0}, blob);
  assert.equal(p.reuse('a', {...info, modified: 0}), undefined);
});

test('absolute expiry and least-recent eviction by byte and count limits', async () => {
  for (const n of [2, 48]) {
    const p = new PreviewPool(n === 2 ? 8 : 4096, 50);
    for (let i = 0; i < n; i++) p.store(String(i), info, blob);
    p.reuse('0', info);
    p.store('new', info, blob);
    assert.equal(p.reuse('1', info), undefined);
    assert.equal(p.reuse('0', info), blob);
    assert.equal(p.reuse('new', info), blob);
    await wait(70);
    assert.equal(p.reuse('0', info), undefined);
    assert.equal(p.reuse('new', info), undefined);
  }
});

test('one browser URL per mounted blob; last release revokes, new bytes do not alias', async () => {
  const views = new DisplayURLs();
  const a = views.acquire(blob), b = views.acquire(blob), other = views.acquire(new Blob(['abcd']));
  assert.equal(a.url, b.url);
  assert.notEqual(a.url, other.url);
  a.release(); a.release();
  assert.equal(await (await fetch(b.url)).text(), 'abcd');
  b.release();
  await assert.rejects(fetch(a.url));
  const c = views.acquire(blob);
  assert.notEqual(c.url, a.url);
  b.release();
  assert.equal(await (await fetch(c.url)).text(), 'abcd');
  c.release(); other.release();
});

test('a decode error drops only the bad bytes and releases each display before unmount', async () => {
  const p = new PreviewPool();
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const load = async () => { p.store('a', info, blob); return blob; };
  const close = p.show('a', load, (url, failed) => first.resolve({ url, failed }));
  const unmount = p.show('a', assert.fail, (url, failed) => second.resolve({ url, failed }));
  const a = await first.promise, b = await second.promise;
  assert.equal(a.url, b.url);
  a.failed();
  assert.equal(p.reuse('a', info), undefined);
  assert.equal(await (await fetch(b.url)).text(), 'abcd');
  const replacement = new Blob(['good']);
  p.store('a', info, replacement);
  b.failed();
  await assert.rejects(fetch(a.url));
  assert.equal(p.reuse('a', info), replacement);
  close(); unmount(); p.clear();
});

test('page teardown cancels pending requests and discards the timer and byte budget', t => {
  const clearTimer = t.mock.method(globalThis, 'clearTimeout');
  const p = new PreviewPool(4);
  p.store('a', info, blob);
  let signal;
  const task = p.join('pending', s => { signal = s; return Promise.resolve(null); });
  p.clear();
  assert.ok(clearTimer.mock.calls.at(-1).arguments[0]);
  assert.equal(signal.aborted, true);
  task.release();
  assert.equal(p.reuse('a', info), undefined);
  p.store('b', info, blob);
  assert.equal(p.reuse('b', info), blob);
  p.clear();
});

test('rejected preview loaders publish failure unless already released', async () => {
  const pool = new PreviewPool(), seen = [];
  const fail = async () => { throw Error('gone'); };
  pool.show('a', fail, url => seen.push(url));
  pool.show('b', fail, url => seen.push(url))();
  await wait(0);
  assert.deepEqual(seen, [null]);
});

test('expired MRU does not evict a live entry while trimming', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const pool = new PreviewPool(8, 100);
  pool.store('expired', info, blob);
  now = 70;
  pool.store('live', info, blob);
  pool.reuse('expired', info);
  now = 101;
  pool.store('new', info, blob);
  assert.equal(pool.reuse('live', info), blob);
  assert.equal(pool.reuse('expired', info), undefined);
  pool.clear();
});
