import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import server from '../server.ts';

// Stand in for the Pi host, not the policy. Exercise the registered handler with a changing roster.
test('only live network peers outside private places can appear; a second user shuts off recall', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'memory-policy-'));
  t.after(() => rmSync(dataDir,{recursive:true}));
  mkdirSync(join(dataDir,'server'));
  const db = new DatabaseSync(join(dataDir,'server','search.sqlite'));
  db.exec('PRAGMA user_version=1; CREATE TABLE messages(session TEXT, entry INTEGER, messageAt INTEGER);');
  db.close();
  const people = ['owner'];
  const closed = new Set(['private', 'private-parent']);
  const root = { get: async (_kind:unknown, {workspace}: {workspace:string}) => ({
    state: {value:{kind:workspace==='archived'?'failed':'live'}},
    info: {value:{present:true,private:closed.has(workspace),name:workspace,
      parent: workspace==='nested' ? 'private-parent' : null}},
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
  type Service = {list: (args:object, context:unknown)=>Promise<{session:string}[]>};
  let service!:Service;
  server.setup({serve(_kind:unknown,make:(...args:unknown[])=>Service) {
    service = make({network:'net'}, {}, {session:'self'}, {
      registry:()=>({value:runtime}),get:()=>({persons:{value:people}}),
    });
  }} as never, {} as never);
  const list = async () => (await service.list({},ctx)).map(row=>row.session);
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
    onSecondPage = () => disabled.push(tool);
    await assert.rejects(list,/Agent to agent/);
    disabled.pop();
  }
  onSecondPage = () => granted.clear();
  await assert.rejects(list,/Agent to agent/);
  granted.add('use');
  onSecondPage = () => { state.value.kind = 'ended'; };
  await assert.rejects(list,/Agent to agent/);
  state.value.kind = 'live';
  onSecondPage = () => people.push('someone');
  await assert.rejects(list,/single-user/);
  onSecondPage = () => assert.fail('an existing second user must block paging');
  await assert.rejects(list,/single-user/);
});
