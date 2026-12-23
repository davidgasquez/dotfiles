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
const names = new Map([[open, {name: 'Visible title', archived: false}]]);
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

test('prefixes are explicit, phrases and operators remain literal', t => {
  const db = fixture();
  t.after(() => db.close());
  const hits = (query: string) => search(db, names, {query}).map(row => row.entry);
  assert.deepEqual(hits('gre* ic*'), [3]);
  assert.deepEqual(hits('"green iced" te*'), [3]);
  assert.deepEqual(hits('gre tea'), []);
  assert.deepEqual(hits('"gre*"'), []);
  assert.deepEqual(hits('gre* OR nothing'), []);
  assert.deepEqual(hits('green\0missing'), []);
  assert.deepEqual(hits('*'), []);
});

test('list and search filter messages by role and half-open time window before paging', t => {
  const db = fixture();
  t.after(() => db.close());
  const window = {since:123, before:124, limit:1};
  assert.deepEqual(search(db,names,{query:'green', ...window}).map(m => m.entry), [1]);
  assert.deepEqual(list(db,names,window).map(m => m.at), [123]);
  assert.deepEqual(list(db,names,{...window,role:'assistant'}), []);
  assert.deepEqual(search(db,names,{query:'green',role:'assistant'}).map(m => m.entry), [3]);
  assert.deepEqual(search(db,names,{query:'green',since:125}), []);
});

test('best match per thread first, then more from each in stable pages', t => {
  const db = fixture();
  t.after(() => db.close());
  const all = new Map(names).set(hidden, {name:'Older',archived:true});
  db.exec(`UPDATE messages SET text='green ' || replace(hex(zeroblob(250)), '0','word ') WHERE rowid=4;
    INSERT INTO message_search(message_search) VALUES('rebuild');`);
  const rows = search(db,all,{query:'green'});
  assert.deepEqual(rows.map(m => m.session), [open,hidden,open]);
  assert.equal(rows[1].archived, true);
  assert.deepEqual(search(db,all,{query:'green',offset:1,limit:1}), [rows[1]]);
  assert.deepEqual(search(db,all,{query:'green',session:open}), [rows[0],rows[2]]);
});

test('around anchors exactly, stays in one conversation and skips entry gaps', t => {
  const db = fixture();
  t.after(() => db.close());
  db.exec(`INSERT INTO messages VALUES(5,'visible','main',10,'assistant',190,'more')`);
  const args = {session:open, from:3, around:1};
  assert.deepEqual(read(db,names,args).map(m => m.entry), [1,3,10]);
  assert.deepEqual(read(db,names,{...args,around:0}).map(m => m.entry), [3]);
  assert.deepEqual(read(db,names,{...args,conversation:'branch'}), []);
  assert.deepEqual(read(db,names,{...args,from:2}), []);
  assert.throws(() => read(db,names,{...args,limit:1}), /around/);
  assert.throws(() => read(db,names,{session:open,around:2}), /from/);
});
