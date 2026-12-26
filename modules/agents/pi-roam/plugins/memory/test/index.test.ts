import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SessionId } from '@earendil-works/pi-roam/v1';
import { list, read, search, withIndex } from '../index.ts';

const open = 'visible' as SessionId;
const hidden = 'not-allowed' as SessionId;
const names = new Map([[open, { name: 'Visible title', archived: false }]]);

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE messages(rowid INTEGER PRIMARY KEY, session TEXT, conversation TEXT, entry INTEGER, role TEXT, messageAt INTEGER, text TEXT, UNIQUE(session,entry));
    CREATE VIRTUAL TABLE message_search USING fts5(text, content='messages', content_rowid='rowid');
    INSERT INTO messages VALUES(1,'visible','main',1,'user',123,'lemon and green tea'),
      (2,'visible','main',3,'assistant',124,'green iced tea'),(3,'visible','branch',4,'user',125,'long'),
      (4,'not-allowed','main',1,'user',126,'green tea');
    INSERT INTO message_search(message_search) VALUES('rebuild');`);
  return db;
}

test('visibility is applied before ranking, paging and direct reads', t => {
  const db = fixture();
  t.after(() => db.close());
  const result = search(db, names, { query: '"green tea"', limit: 1 });
  assert.equal(result.length, 1);
  assert.equal(result[0].name, 'Visible title');
  assert.equal(result[0].entry, 1);
  assert.deepEqual(search(db, names, { session: hidden, query: 'green' }), []);
  assert.deepEqual(read(db, names, { session: hidden }), []);
  assert.deepEqual(search(db, new Map(), { query: 'green' }), []);
  assert.equal(search(db, names, { query: 'green tea', offset: 1 }).length, 1);
  assert.deepEqual(search(db, names, { query: 'green OR tea' }), []);
  assert.deepEqual(search(db, names, { query: '"" * ()' }), []);
});

test('all query terms are required in literal mode, even beyond the first 32', t => {
  const db = fixture();
  t.after(() => db.close());
  const prefix = 'green '.repeat(32);
  assert.equal(search(db, names, { query: prefix + 'tea' }).length, 2);
  assert.deepEqual(search(db, names, { query: prefix + 'missing' }), []);
});

test('oversized excerpts retain the match without leaking markers', t => {
  const db = fixture();
  t.after(() => db.close());
  db.prepare('UPDATE messages SET text=? WHERE entry=4').run('x'.repeat(500) + ' needle needle');
  db.exec("INSERT INTO message_search(message_search) VALUES('rebuild')");
  const [hit] = search(db, names, { query: 'needle' });
  assert.match(hit.snippet, /^…x+ needle needle$/);
  assert.ok(Array.from(hit.snippet).length <= 420);
});

test('chronological tail and inclusive entry reads across gaps', t => {
  const db = fixture();
  t.after(() => db.close());
  assert.deepEqual(read(db, names, { session: open, limit: 2 }).map(m => m.entry), [3, 4]);
  assert.deepEqual(read(db, names, { session: open, from: 2, conversation: 'main' }).map(m => m.entry), [3]);
  assert.deepEqual(read(db, names, { session: open, from: 5 }), []);
});

test('long Unicode text resumes without losing characters', t => {
  const db = fixture();
  t.after(() => db.close());
  const full = '🌸'.repeat(8001);
  db.prepare('UPDATE messages SET text=? WHERE entry=4').run(full);
  const [a] = read(db, names, { session: open, from: 4 });
  assert.equal(a.nextOffset, 8000);
  const [b] = read(db, names, { session: open, from: 4, offset: a.nextOffset });
  assert.equal(a.text + b.text, full);
  assert.equal(b.nextOffset, undefined);
});

test('missing or unknown indexes fail closed, format 1 opens read-only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thread-memory-'));
  try {
    const path = join(dir, 'fixture.sqlite');
    assert.throws(() => withIndex(path, () => null));
    const db = new DatabaseSync(path);
    assert.throws(() => withIndex(path, () => null), /Unsupported/);
    db.exec('PRAGMA user_version=1');
    db.close();
    assert.equal(withIndex(path, conn => conn.prepare('PRAGMA busy_timeout').get()?.timeout), 5000);
    assert.throws(() => withIndex(path, conn => conn.exec('CREATE TABLE test(a)')), /readonly/);
  } finally { rmSync(dir, { recursive: true }); }
});

test('literal mode prefixes are explicit, phrases and operators remain literal', t => {
  const db = fixture();
  t.after(() => db.close());
  const hits = (query: string) => search(db, names, { query }).map(row => row.entry);
  assert.deepEqual(hits('gre* ic*'), [3]);
  assert.deepEqual(hits('"green iced" te*'), [3]);
  assert.deepEqual(hits('gre tea'), []);
  assert.deepEqual(hits('"gre*"'), []);
  assert.deepEqual(hits('gre* OR nothing'), []);
  assert.deepEqual(hits('green\0missing'), []);
  assert.deepEqual(hits('*'), []);
});

test('explicit native FTS5 syntax supports operators and rejects malformed queries', t => {
  const db = fixture();
  t.after(() => db.close());
  const hits = (query: string) => search(db, names, { query, syntax: 'fts5', sort: 'oldest' }).map(row => row.entry);
  assert.deepEqual(hits('lemon OR iced'), [1, 3]);
  assert.deepEqual(hits('green NOT iced'), [1]);
  assert.deepEqual(hits('NEAR(lemon tea, 3)'), [1]);
  assert.deepEqual(hits('(lemon OR long) NOT iced'), [1, 4]);
  assert.deepEqual(hits('   '), []);
  for (const bad of ['foo OR', '(unclosed', 'col:green', 'NOT green', '"unterminated', 'green\0tea']) {
    assert.throws(() => search(db, names, { query: bad, syntax: 'fts5' }), { code: 'invalid', reason: 'args' });
  }
});

test('search defaults to standard BM25 rank instead of round-robin and supports chronological sorting', t => {
  const db = fixture();
  t.after(() => db.close());
  const all = new Map(names).set(hidden, { name: 'Older', archived: true });
  db.exec(`UPDATE messages SET text='green ' || replace(hex(zeroblob(250)), '0','word ') WHERE rowid=4;
    INSERT INTO message_search(message_search) VALUES('rebuild');`);
  // Both hits in `open` are much shorter/denser for "green" than the padded row in `hidden`.
  const byRank = search(db, all, { query: 'green' });
  assert.deepEqual(byRank.map(m => m.session), [open, open, hidden]);
  assert.equal(byRank[2].archived, true);
  assert.deepEqual(search(db, all, { query: 'green', offset: 1, limit: 1 }), [byRank[1]]);
  // Chronological sorts override BM25 rank cleanly.
  assert.deepEqual(search(db, all, { query: 'green', sort: 'newest' }).map(m => m.at), [126, 124, 123]);
  assert.deepEqual(search(db, all, { query: 'green', sort: 'oldest' }).map(m => m.at), [123, 124, 126]);
  assert.deepEqual(search(db, all, { query: 'green', sort: 'newest', offset: 1, limit: 1 }).map(m => m.at), [124]);
});

test('list and search filter messages by role and half-open time window before paging', t => {
  const db = fixture();
  t.after(() => db.close());
  const window = { since: 123, before: 124, limit: 1 };
  assert.deepEqual(search(db, names, { query: 'green', ...window }).map(m => m.entry), [1]);
  assert.deepEqual(list(db, names, window).map(m => m.at), [123]);
  assert.deepEqual(list(db, names, { ...window, role: 'assistant' }), []);
  assert.deepEqual(search(db, names, { query: 'green', role: 'assistant' }).map(m => m.entry), [3]);
  assert.deepEqual(search(db, names, { query: 'green', since: 125 }), []);
});

test('list fixes out-of-order messageAt, avoids N+1, supports title discovery and chronological sort', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE messages(rowid INTEGER PRIMARY KEY, session TEXT, conversation TEXT, entry INTEGER, role TEXT, messageAt INTEGER, text TEXT, UNIQUE(session,entry));
    CREATE VIRTUAL TABLE message_search USING fts5(text, content='messages', content_rowid='rowid');
    INSERT INTO messages VALUES
      (1,'s1','main',1,'user',500,'newer timestamp earlier entry'),
      (2,'s1','branch',2,'assistant',200,'older timestamp later entry'),
      (3,'s2','main',1,'user',300,'middle'),
      (4,'s3','main',1,'user',100,'oldest');`);
  const all = new Map<SessionId, { name: string; archived: boolean }>([
    ['s1' as SessionId, { name: 'Pi NixOS Memory Plugin', archived: false }],
    ['s2' as SessionId, { name: 'NixOS Config Notes', archived: false }],
    ['s3' as SessionId, { name: 'Old Memory Thread', archived: true }],
    ['s4' as SessionId, { name: 'Unindexed Memory Draft', archived: false }],
  ]);
  // Out-of-order timestamps: MAX(messageAt) = 500, not entry 2's 200.
  assert.deepEqual(list(db, all, {}).map(r => [r.session, r.at]), [['s1', 500], ['s2', 300], ['s3', 100], ['s4', 0]]);
  // Half-open window excludes 500 and finds 200.
  assert.deepEqual(list(db, all, { before: 400 }).map(r => [r.session, r.at]), [['s2', 300], ['s1', 200], ['s3', 100]]);
  // Chronological oldest puts unindexed (at = 0) last.
  assert.deepEqual(list(db, all, { sort: 'oldest' }).map(r => [r.session, r.at]), [['s3', 100], ['s2', 300], ['s1', 500], ['s4', 0]]);
  // Case-insensitive all-terms title discovery.
  assert.deepEqual(list(db, all, { title: 'memory nixos' }).map(r => r.session), ['s1']);
  assert.deepEqual(list(db, all, { title: 'MEMORY' }).map(r => r.session), ['s1', 's3', 's4']);
  assert.deepEqual(list(db, all, { title: '   ' }), []);
  // Single query (no N+1) regardless of thread count.
  let prepares = 0;
  const orig = db.prepare.bind(db);
  db.prepare = ((sql: string) => { prepares++; return orig(sql); }) as typeof db.prepare;
  list(db, all, {});
  assert.equal(prepares, 1);
});

test('larger bounded pages default to 20 and allow up to 50 for search and 100 for list', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE messages(rowid INTEGER PRIMARY KEY, session TEXT, conversation TEXT, entry INTEGER, role TEXT, messageAt INTEGER, text TEXT, UNIQUE(session,entry));
    CREATE VIRTUAL TABLE message_search USING fts5(text, content='messages', content_rowid='rowid');`);
  const insert = db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?)');
  const all = new Map<SessionId, { name: string; archived: boolean }>();
  for (let i = 1; i <= 25; i++) {
    const id = `s${String(i).padStart(2, '0')}` as SessionId;
    all.set(id, { name: `Thread ${i}`, archived: false });
    insert.run(i, id, 'main', 1, 'user', i * 10, `common keyword item ${i}`);
  }
  db.exec("INSERT INTO message_search(message_search) VALUES('rebuild')");
  assert.equal(search(db, all, { query: 'keyword' }).length, 20);
  assert.equal(search(db, all, { query: 'keyword', limit: 50 }).length, 25);
  assert.equal(list(db, all, {}).length, 20);
  assert.equal(list(db, all, { limit: 100 }).length, 25);
});

test('around anchors exactly, stays in one conversation and skips entry gaps', t => {
  const db = fixture();
  t.after(() => db.close());
  db.exec(`INSERT INTO messages VALUES(5,'visible','main',10,'assistant',190,'more')`);
  const args = { session: open, from: 3, around: 1 };
  assert.deepEqual(read(db, names, args).map(m => m.entry), [1, 3, 10]);
  assert.deepEqual(read(db, names, { ...args, around: 0 }).map(m => m.entry), [3]);
  assert.deepEqual(read(db, names, { ...args, conversation: 'branch' }), []);
  assert.deepEqual(read(db, names, { ...args, from: 2 }), []);
  assert.throws(() => read(db, names, { ...args, limit: 1 }), /around/);
  assert.throws(() => read(db, names, { session: open, around: 2 }), /from/);
});

test('read rejects invalid combinations as argument errors even before checking access', t => {
  const db = fixture();
  t.after(() => db.close());
  for (const options of [{ offset: 0 }, { around: 0 }, { from: 1, around: 1, limit: 1 }, { from: 1, around: 1, offset: 0 }]) {
    assert.throws(() => read(db, names, { session: hidden, ...options }), { code: 'invalid', reason: 'args' });
  }
});

test('thread ordering breaks time ties by session id independent of locale and insertion order', t => {
  const db = fixture();
  t.after(() => db.close());
  const tied = new Map(['a', 'Z', 'B'].map(id => [id as SessionId, { name: 'thread', archived: false }]));
  assert.deepEqual(list(db, tied, {}).map(row => row.session), ['B', 'Z', 'a']);
  assert.equal(list(db, tied, { offset: 1, limit: 1 })[0].session, 'Z');
});

test('format 2 matches CJK phrases across token boundaries and pages the original text', t => {
  const dir = mkdtempSync(join(tmpdir(), 'thread-memory-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'index.sqlite');
  const db = fixture();
  const stored = '東\u001f京\u001f\ue000gap\ue000、大\u001f阪';
  db.prepare('UPDATE messages SET text=? WHERE rowid=1').run(stored);
  db.prepare('UPDATE messages SET text=? WHERE entry=3').run('x'.repeat(7996) + ' ' + stored);
  db.exec("PRAGMA user_version=2; INSERT INTO message_search(message_search) VALUES('rebuild')");
  db.prepare('VACUUM INTO ?').run(file);
  db.close();
  withIndex(file, (conn, format) => {
    assert.equal(format, 2);
    const hits = (query: string) => search(conn, names, { query, sort: 'oldest' }, format);
    assert.equal(hits('東京')[0].snippet, '東京、大阪');
    assert.equal(hits('"東京 大阪"')[0].entry, 1);
    assert.deepEqual(hits('京大'), []);
    const args = { session: open, from: 3, limit: 1 };
    const [page] = read(conn, names, args, format);
    assert.equal(page.nextOffset, 8000);
    assert.equal(read(conn, names, { ...args, offset: page.nextOffset }, format)[0].text, '大阪');
  });
});
