import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/pi-roam/v1';
import { type Extension, withChordHost } from '@earendil-works/pi-roam/v1/worker';
import { HarnessPlugins, type HarnessTool } from '@earendil-works/pi-roam/v1/worker/harness';
import { Memory } from '../own.ts';
import worker from '../worker.ts';

function setup() {
  let extensions: readonly Extension[] = [];
  const self = {
    contribute(key: unknown, value: readonly Extension[]) {
      assert.equal(key, HarnessPlugins);
      extensions = value;
    },
  };
  worker.setup({} as never, self as never);
  assert.equal(extensions.length, 1);
  return extensions[0];
}

test('worker contributes tools globally via HarnessPlugins without main-only restriction', () => {
  const ext = setup();
  assert.equal(ext.name, 'local.memory.tools');
  assert.equal(ext.namespace?.name, 'local__memory');
  assert.match(ext.namespace?.instructions ?? '', /not only human/i);
  const tools = (ext.tools ?? []) as readonly HarnessTool[];
  assert.deepEqual(tools.map(t => t.name), ['local__memory__list', 'local__memory__search', 'local__memory__read']);
  assert.ok(tools.every(t => t.replay === 'safe' && t.scope === undefined));
});

test('worker tools invoke zero-params Memory RPC and return structured answers', async () => {
  const ext = setup();
  const tools = ext.tools!;
  const calls: unknown[] = [];
  const ctx = {
    get: async (kind: unknown, params: object) => {
      assert.equal(kind, Memory);
      const call = (verb: string) => async (args: object) => {
        calls.push({ verb, params, args });
        return [{ session: 's1' }];
      };
      return { list: call('list'), search: call('search'), read: call('read') };
    },
  };
  const context = withChordHost({ root: (run: (ctx: unknown) => unknown) => run(ctx) } as never, BACKGROUND_CONTEXT);
  const run = (index: number, args: object) => tools[index].execute(args as never, {} as never, context);
  assert.deepEqual(await run(0, { title: 'nix' }), {
    output: [{ type: 'text', text: '[{"session":"s1"}]' }],
    structuredOutput: [{ session: 's1' }],
  });
  await run(1, { query: 'tea OR coffee', syntax: 'fts5', sort: 'newest' });
  await run(2, { session: 's1', from: 1, around: 2 });
  assert.deepEqual(calls, [
    { verb: 'list', params: {}, args: { title: 'nix' } },
    { verb: 'search', params: {}, args: { query: 'tea OR coffee', syntax: 'fts5', sort: 'newest' } },
    { verb: 'read', params: {}, args: { session: 's1', from: 1, around: 2 } },
  ]);
});
