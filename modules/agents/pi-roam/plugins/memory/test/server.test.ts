import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { SessionId, WorkspaceId } from '@earendil-works/pi-roam/v1';
import { withStore } from '../metadata.ts';
import { Memory, type Hits, type List, type Page, type Read, type Search, type Threads } from '../own.ts';
import server from '../server.ts';

function setup(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'memory-server-'));
  t.after(() => rmSync(dataDir, { recursive: true }));
  mkdirSync(join(dataDir, 'server'));
  const searchDb = new DatabaseSync(join(dataDir, 'server', 'search.sqlite'));
  searchDb.exec(`PRAGMA user_version=1;
    CREATE TABLE messages(rowid INTEGER PRIMARY KEY, session TEXT, conversation TEXT, entry INTEGER, role TEXT, messageAt INTEGER, text TEXT, UNIQUE(session,entry));
    CREATE VIRTUAL TABLE message_search USING fts5(text, content='messages', content_rowid='rowid');
    INSERT INTO messages VALUES
      (1,'self','main',1,'user',100,'tea in current session'),
      (2,'live','main',1,'user',110,'tea in project'),
      (3,'secret','main',1,'user',120,'tea in private thread'),
      (4,'old','main',1,'user',130,'tea in archived thread'),
      (5,'nested','main',1,'user',140,'tea in nested private project'),
      (6,'under-archived','main',1,'user',150,'tea in archived project'),
      (7,'deleted','main',1,'user',160,'tea in deleted thread'),
      (8,'orphan','main',1,'user',170,'tea in orphan thread');
    INSERT INTO message_search(message_search) VALUES('rebuild');`);
  searchDb.close();
  const store = new DatabaseSync(join(dataDir, 'server', 'store.sqlite'));
  t.after(() => store.close());
  store.exec(`
    CREATE TABLE "pi.things.store:pi.things.workspaces" (workspace TEXT PRIMARY KEY, parent TEXT, kind TEXT,
      name TEXT, private INTEGER, archivedAt INTEGER, archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE chord_tables (name TEXT PRIMARY KEY, definition TEXT NOT NULL);
    INSERT INTO chord_tables VALUES ('pi.things.store:pi.things.workspaces', '{"version":1,"state":"ready"}');
    INSERT INTO "pi.things.store:pi.things.workspaces" VALUES
      ('root','','pi.things.pi','Pi',0,0,0),
      ('self','root','pi.sessions.session','Current',0,0,0),
      ('proj','root','pi.coding.project','Project',0,0,0),
      ('live','proj','pi.sessions.session','Live',0,0,0),
      ('secret','root','pi.sessions.session','Secret',1,0,0),
      ('old','proj','pi.sessions.session','Past',0,42,1),
      ('priv-proj','proj','pi.coding.project','Private Subproject',1,0,0),
      ('nested','priv-proj','pi.sessions.session','Nested Private',0,0,0),
      ('arch-proj','root','pi.coding.project','Archived Project',0,99,1),
      ('under-archived','arch-proj','pi.sessions.session','Child of Archived',0,0,0),
      ('orphan','removed','pi.sessions.session','Orphan',0,0,0);
  `);
  type Service = {
    list: (args: List) => Promise<Threads>;
    search: (args: Search) => Promise<Hits>;
    read: (args: Read) => Promise<Page>;
  };
  let service!: Service;
  let admit!: (params: object, principal: { kind: string; session?: string }) => { value: { kind: string; reason?: string } };
  server.setup({
    serve(kind: unknown, make: (...args: unknown[]) => Service, options: { admit: typeof admit }) {
      assert.equal(kind, Memory);
      admit = options.admit;
      service = make({}, {}, {}, { registry: () => ({ value: { dataDir } }) });
    },
  } as never, {} as never);
  return { dataDir, store, service, admit };
}

test('worker-only zero-params RPC admits workers and denies people and server', t => {
  const { admit } = setup(t);
  assert.equal(admit({}, { kind: 'worker', session: 'self' }).value.kind, 'allow');
  assert.equal(admit({}, { kind: 'person' }).value.kind, 'deny');
  assert.equal(admit({}, { kind: 'server' }).value.kind, 'deny');
});

test('personal Pi exposes all existing threads including private, archived and current while excluding deleted and orphans', async t => {
  const { service } = setup(t);
  const all = await service.list({});
  assert.deepEqual(all.map(r => [r.session, r.name, r.archived, r.project ?? null, r.at]), [
    ['under-archived', 'Child of Archived', true, 'arch-proj', 150],
    ['nested', 'Nested Private', false, 'priv-proj', 140],
    ['old', 'Past', true, 'proj', 130],
    ['secret', 'Secret', false, null, 120],
    ['live', 'Live', false, 'proj', 110],
    ['self', 'Current', false, null, 100],
  ]);
  assert.deepEqual((await service.list({ scope: 'live' })).map(r => r.session), ['nested', 'secret', 'live', 'self']);
  assert.deepEqual((await service.list({ scope: 'archived' })).map(r => r.session), ['under-archived', 'old']);
  assert.deepEqual((await service.list({ project: 'proj' as WorkspaceId })).map(r => r.session), ['old', 'live']);
  assert.deepEqual((await service.list({ project: 'priv-proj' as WorkspaceId })).map(r => r.session), ['nested']);

  const hits = await service.search({ query: 'tea', sort: 'newest' });
  assert.deepEqual(hits.map(h => h.session), ['under-archived', 'nested', 'old', 'secret', 'live', 'self']);
  assert.deepEqual(await service.search({ query: 'tea', session: 'deleted' as SessionId }), []);
  assert.deepEqual(await service.search({ query: 'tea', session: 'orphan' as SessionId }), []);
  assert.deepEqual(await service.read({ session: 'deleted' as SessionId }), []);
  assert.deepEqual(await service.read({ session: 'orphan' as SessionId }), []);
  assert.equal((await service.read({ session: 'secret' as SessionId }))[0].text, 'tea in private thread');
  assert.equal((await service.read({ session: 'self' as SessionId }))[0].text, 'tea in current session');
});

test('store opens read-only with busy timeout and fails closed on unsupported workspaces metadata', async t => {
  const { dataDir, store, service } = setup(t);
  withStore(join(dataDir, 'server', 'store.sqlite'), db => {
    assert.equal(db.prepare('PRAGMA busy_timeout').get()?.timeout, 5000);
    assert.throws(() => db.exec('CREATE TABLE test(a)'), /readonly/);
  });
  store.exec(`UPDATE chord_tables SET definition='{"version":2,"state":"ready"}'`);
  await assert.rejects(() => service.list({}), /Unsupported Pi workspace metadata/);
  store.exec(`UPDATE chord_tables SET definition='{"version":1,"state":"migrating"}'`);
  await assert.rejects(() => service.list({}), /Unsupported Pi workspace metadata/);
  store.exec(`DELETE FROM chord_tables`);
  await assert.rejects(() => service.list({}), /Unsupported Pi workspace metadata/);
});
