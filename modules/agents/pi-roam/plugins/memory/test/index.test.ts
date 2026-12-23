import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SessionId } from '@earendil-works/pi-roam/v1';
import { read, search, withIndex } from '../index.ts';

const open = 'visible' as SessionId;
const hidden = 'not-allowed' as SessionId;
const names = new Map([[open, 'Visible title']]);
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

test('visibility is applied before ranking, paging and direct reads', () => {
  const db = fixture();
  const result = search(db, names, {query:'"green tea"', limit:1});
  assert.equal(result.length, 1);
  assert.equal(result[0].name, 'Visible title');
  assert.equal(result[0].entry, 1);
  assert.deepEqual(search(db, names, {session:hidden, query:'green'}), []);
  assert.deepEqual(read(db, names, {session:hidden}), []);
  assert.deepEqual(search(db, new Map(), {query:'green'}), []);
  assert.equal(search(db, names, {query:'green tea', offset:1}).length, 1);
  assert.deepEqual(search(db, names, {query:'green OR tea'}), []);
  assert.deepEqual(search(db, names, {query:'\"\" * ()'}), []);
  db.close();
});
test('all query terms are required, even beyond the first 32', t => {
  const db = fixture();
  t.after(() => db.close());
  const prefix = 'green '.repeat(32);
  assert.equal(search(db, names, {query:prefix + 'tea'}).length, 2);
  assert.deepEqual(search(db, names, {query:prefix + 'missing'}), []);
});
test('oversized excerpts retain the match without leaking markers', t => {
  const db = fixture();
  t.after(() => db.close());
  db.prepare('UPDATE messages SET text=? WHERE entry=4').run('x'.repeat(500) + ' needle needle');
  db.exec("INSERT INTO message_search(message_search) VALUES('rebuild')");
  const [hit] = search(db, names, {query:'needle'});
  assert.match(hit.snippet, /^…x+ needle needle$/);
  assert.ok(Array.from(hit.snippet).length <= 420);
});
test('chronological tail and inclusive entry reads across gaps', () => {
  const db = fixture();
  assert.deepEqual(read(db,names,{session:open,limit:2}).map(m=>m.entry),[3,4]);
  assert.deepEqual(read(db,names,{session:open,from:2,conversation:'main'}).map(m=>m.entry),[3]);
  assert.deepEqual(read(db,names,{session:open,from:5}),[]);
  db.close();
});
test('long Unicode text resumes without losing characters', () => {
  const db = fixture();
  const full = '🌸'.repeat(8001);
  db.prepare('UPDATE messages SET text=? WHERE entry=4').run(full);
  const [a] = read(db,names,{session:open,from:4});
  assert.equal(a.nextOffset,8000);
  const [b] = read(db,names,{session:open,from:4,offset:a.nextOffset});
  assert.equal(a.text+b.text,full);
  assert.equal(b.nextOffset,undefined);
  db.close();
});
test('missing or unknown indexes fail closed, format 1 opens read-only', () => {
  const dir = mkdtempSync(join(tmpdir(),'thread-memory-'));
  try {
    const path = join(dir,'fixture.sqlite');
    assert.throws(() => withIndex(path,()=>null));
    const db = new DatabaseSync(path);
    assert.throws(() => withIndex(path,()=>null), /Unsupported/);
    db.exec('PRAGMA user_version=1');
    db.close();
    assert.throws(() => withIndex(path,conn=>conn.exec('CREATE TABLE test(a)')), /readonly/);
  } finally { rmSync(dir,{recursive:true}); }
});
