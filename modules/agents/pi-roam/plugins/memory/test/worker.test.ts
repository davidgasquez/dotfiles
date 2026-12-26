import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/pi-roam/v1';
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

test('worker tools invoke zero-params Memory RPC and return structured answers', async t => {
  const write = t.mock.method(process.stderr, 'write', () => true);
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
  assert.equal(write.mock.callCount(), 2);
  assert.match(String(write.mock.calls[0].arguments[0]), /^local\.memory: task=search outcome=success ms=\d+\n$/);
  assert.match(String(write.mock.calls[1].arguments[0]), /^local\.memory: task=read outcome=success ms=\d+\n$/);
  assert.deepEqual(calls, [
    { verb: 'list', params: {}, args: { title: 'nix' } },
    { verb: 'search', params: {}, args: { query: 'tea OR coffee', syntax: 'fts5', sort: 'newest' } },
    { verb: 'read', params: {}, args: { session: 's1', from: 1, around: 2 } },
  ]);
});

test('failed and cancelled calls rethrow without logging private details', async t => {
  const write = t.mock.method(process.stderr, 'write', () => true);
  const [, search, read] = setup().tools!;
  const error = Error('private details');
  const context = withChordHost({ root: async () => { throw error; } } as never, BACKGROUND_CONTEXT);
  const cancelled = withAbortSignal(AbortSignal.abort(error), context);
  await assert.rejects(async () => search.execute({ query: 'private' } as never, {} as never, context), e => e === error);
  await assert.rejects(async () => read.execute({ session: 's1' } as never, {} as never, cancelled), e => e === error);
  assert.equal(write.mock.callCount(), 2);
  assert.match(String(write.mock.calls[0].arguments[0]), /^local\.memory: task=search outcome=error ms=\d+\n$/);
  assert.match(String(write.mock.calls[1].arguments[0]), /^local\.memory: task=read outcome=cancelled ms=\d+\n$/);
});
