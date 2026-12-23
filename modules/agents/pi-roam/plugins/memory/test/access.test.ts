import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import server from '../server.ts';

// Stand in for the Pi host, not the policy. Exercise the registered handler with a changing roster.
function host(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'memory-policy-'));
  t.after(() => rmSync(dataDir,{recursive:true}));
  mkdirSync(join(dataDir,'server'));
  const db = new DatabaseSync(join(dataDir,'server','search.sqlite'));
  db.exec(`PRAGMA user_version=1;
    CREATE TABLE messages(rowid INTEGER PRIMARY KEY, session TEXT, conversation TEXT, entry INTEGER, role TEXT, messageAt INTEGER, text TEXT);
    CREATE VIRTUAL TABLE message_search USING fts5(text, content='messages', content_rowid='rowid');
    INSERT INTO messages VALUES(1,'old','main',1,'user',123,'tea'), (2,'secret','main',1,'user',124,'tea');
    INSERT INTO message_search(message_search) VALUES('rebuild');`);
  db.close();
  const people = ['owner'];
  const closed = new Set(['private', 'private-parent']);
  const root = { get: async (_kind:unknown, {workspace}: {workspace:string}) => ({
    state: {value:{kind:workspace==='archived'?'failed':'live'}},
    info: {value:{present:true,private:closed.has(workspace),name:workspace,
      kind: workspace==='proj' ? 'pi.coding.project' : 'pi.sessions.session',
      parent: workspace==='nested' ? 'private-parent' : workspace==='peer' ? 'proj' : null}},
  }) };
  const runtime = { dataDir, host: {root: (run: (ctx:unknown)=>unknown) => run(root)} };
  const disabled: string[] = [];
  const granted = new Set(['use']);
  const state = {value:{kind:'live'}};
  let onSecondPage: () => void = () => {};
  const ctx = { get: async () => ({ state, granted, disabled:{value:disabled},
    list: async ({cursor}: {cursor?:string}) => {
      if (!cursor) return {
        next:'page2',sessions:[{may:'reply',session:'reply'}, {may:'start',by:'admin',session:'admin'},
          ...['self','private','nested','archived'].map(session=>({may:'start',by:'network',session}))],
      };
      onSecondPage();
      return {sessions:[{may:'start',by:'network',session:'peer'}]};
    },
  }) };
  type Service = {
    list: (args:object, context:unknown)=>Promise<{session:string}[]>;
    search: (args:object, context:unknown)=>Promise<{session:string}[]>;
    read: (args:object, context:unknown)=>Promise<{text:string}[]>;
  };
  let service!:Service;
  server.setup({serve(_kind:unknown,make:(...args:unknown[])=>Service) {
    service = make({network:'net'}, {}, {session:'self'}, {
      registry:()=>({value:runtime}),get:()=>({persons:{value:people}}),
    });
  }} as never, {} as never);
  const list = async (args: object = {scope:'live'}) => (await service.list(args,ctx)).map(row=>row.session);
  return { dataDir, service, ctx, list, people, closed, disabled, granted, state,
    onPage: (fn: () => void) => { onSecondPage = fn; } };
}

test('only live network peers outside private places can appear; a second user shuts off recall', async t => {
  const { list, people, closed, disabled, granted, state, onPage } = host(t);
  assert.deepEqual(await list(),['peer']);
  closed.add('peer');
  assert.deepEqual(await list(),[]);
  closed.add('self');
  await assert.rejects(list,/private places/);
  closed.delete('self');
  disabled.push('answer');
  await assert.rejects(list,/answers/);
  disabled.pop();
  closed.delete('peer');
  for (const tool of ['answer', 'list']) {
    onPage(() => disabled.push(tool));
    await assert.rejects(list,/Agent to agent/);
    disabled.pop();
  }
  onPage(() => granted.clear());
  await assert.rejects(list,/Agent to agent/);
  granted.add('use');
  onPage(() => { state.value.kind = 'ended'; });
  await assert.rejects(list,/Agent to agent/);
  state.value.kind = 'live';
  onPage(() => people.push('someone'));
  await assert.rejects(list,/single-user/);
  onPage(() => assert.fail('an existing second user must block paging'));
  await assert.rejects(list,/single-user/);
});

test('archives share the same access boundary across discovery, search and direct reads', async t => {
  const { dataDir, service, ctx, list, closed, disabled, people } = host(t);
  const store = new DatabaseSync(join(dataDir,'server','store.sqlite'));
  t.after(() => store.close());
  store.exec(`
    CREATE TABLE "pi.things.store:pi.things.workspaces" (workspace TEXT PRIMARY KEY, parent TEXT, kind TEXT,
      name TEXT, private INTEGER, archivedAt INTEGER, archived INTEGER AS (archivedAt > 0));
    CREATE TABLE "pi.things.store:pi.things.places" (workspace TEXT, thing TEXT, kind TEXT, archivedAt INTEGER);
    CREATE TABLE "pi.things.store:pi.things.switches" (workspace TEXT, itemKey TEXT, shown INTEGER);
    CREATE TABLE "pi.things.store:pi.things.roles" (partyKey TEXT, at TEXT, role TEXT);
    CREATE TABLE "pi.things.store:pi.things.elevations" (partyKey TEXT, at TEXT);
    CREATE TABLE "pi.agent-to-agent.store:pi.agent-to-agent.inboxes" (session TEXT, inbox TEXT);
    CREATE TABLE chord_tables AS SELECT name, '{"version":1,"state":"ready"}' AS definition
      FROM sqlite_master WHERE type='table' AND name LIKE 'pi.%';
    INSERT INTO "pi.things.store:pi.things.workspaces" VALUES
      ('root','','pi.things.pi','Pi',0,0), ('self','root','pi.sessions.session','Here',0,0),
      ('proj','root','pi.coding.project','Project',0,0), ('peer','proj','pi.sessions.session','Live',0,0),
      ('old','proj','pi.sessions.session','Past',0,42), ('secret','root','pi.sessions.session','Secret',1,42),
      ('missing','removed','pi.sessions.session','Orphan',0,42), ('other','root','pi.sessions.session','Other',0,42),
      ('quiet','root','pi.sessions.session','Quiet',0,42), ('priv','root','pi.coding.project','Private',1,0),
      ('nested','priv','pi.sessions.session','Nested',0,42), ('power','root','pi.sessions.session','Admin',0,42),
      ('elevated','root','pi.sessions.session','Elevated',0,42), ('closed','root','pi.sessions.session','Closed',0,42);
    INSERT INTO "pi.things.store:pi.things.places" VALUES ('root','net','pi.agent-to-agent.messages',0),
      ('other','override','pi.agent-to-agent.messages',42);
    INSERT INTO "pi.things.store:pi.things.switches" VALUES ('quiet','thing/net',0);
    INSERT INTO "pi.things.store:pi.things.roles" VALUES ('agent/power','root','admin'), ('agent/old','old','editor');
    INSERT INTO "pi.things.store:pi.things.elevations" VALUES ('agent/elevated','root');
    INSERT INTO "pi.agent-to-agent.store:pi.agent-to-agent.inboxes" VALUES ('closed','replies');
  `);
  assert.deepEqual(await list({}), ['old','peer']);
  assert.deepEqual(await list({scope:'archived'}), ['old']);
  assert.deepEqual(await list({project:'proj'}), ['old','peer']);
  assert.deepEqual(await list({project:'other'}), []);
  assert.deepEqual(await service.search({query:'tea',scope:'live'},ctx), []);
  assert.deepEqual(await service.search({query:'tea',project:'other'},ctx), []);
  assert.deepEqual(await service.search({query:'tea',project:'proj'},ctx), [{session:'old', name:'Past',
    archived:true, project:'proj', role:'user', at:123, conversation:'main', entry:1, snippet:'tea'}]);
  assert.deepEqual(await service.read({session:'secret'},ctx), []);
  const read = () => service.read({session:'old'},ctx);
  assert.equal((await read())[0].text,'tea');
  store.exec(`INSERT INTO "pi.agent-to-agent.store:pi.agent-to-agent.inboxes" VALUES ('old','replies')`);
  assert.deepEqual(await read(), []);
  assert.deepEqual(await service.search({query:'tea',session:'old'},ctx), []);
  store.exec(`UPDATE chord_tables SET definition='{"version":2,"state":"ready"}'`);
  await assert.rejects(read, /Unsupported Pi archive/);
  assert.deepEqual(await list({scope:'live'}), ['peer']);
  closed.add('self');
  await assert.rejects(read,/private places/);
  closed.delete('self');
  disabled.push('list');
  await assert.rejects(read,/Agent to agent/);
  people.push('someone');
  await assert.rejects(read,/single-user/);
});
