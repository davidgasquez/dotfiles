import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recent, hoverBudget, plan, ordered, schedule, finish, stableSessions } from '../policy.ts';

test('expires on departure, oldest first; current and duplicates excluded', () => {
  let a = recent([], 'a', 'b', 0);
  a = recent(a, 'b', 'c', 10);
  a = recent(a, 'c', 'd', 20);
  a = recent(a, 'd', 'e', 30);
  assert.deepEqual(a.map(v => v.session), ['d','c','b']);
  a = recent(a, 'e', 'd', 40);
  assert.deepEqual(a.map(v => v.session), ['e','c','b']);
  assert.deepEqual(recent(a, undefined, 'd', 270010).map(v => v.session), ['e','c']);
  assert.deepEqual(recent(a, undefined, 'd', 270040), []);
});
test('a hover cycle is bounded; expiry is rolling', () => {
  const allow = hoverBudget();
  assert.equal(allow('a', 0), true);
  assert.equal(allow('a', 90), false);
  assert.equal(allow('b', 100), true);
  assert.equal(allow('c', 200), true);
  assert.equal(allow('d', 29999), false);
  assert.equal(allow('d', 30000), true);
  assert.equal(allow('b', 30001), false);
});

test('no cap, no time expiry, no restart on changed order', () => {
  const ids = Array.from({length: 350}, (_, i) => String(i));
  let kept = [];
  for (const id of ids) {
    const { current, next } = plan(kept, ids);
    assert.equal(current, kept);
    assert.equal(next, id);
    kept = [...current, next];
  }
  const done = plan(kept, [...ids].reverse());
  assert.equal(done.current, kept);
  assert.equal(done.next, undefined);
});
test('archive, restore, create, revoke and sign out follow the live list', () => {
  const { current, next } = plan(['a','b','c'], ['d','b']);
  assert.deepEqual(current, ['b']);
  assert.equal(next, 'd');
  assert.equal(plan(current, ['c','b','d']).next, 'c');
  assert.deepEqual(plan(current, []), {current: [], next: undefined});
});

test('a transient list gap pauses starts but only a ready list can prune holds', () => {
  const state = { kept: ['a','b'], pending: ['b'] };
  const paused = schedule(state, undefined, 2);
  assert.equal(paused.retained, state);
  assert.equal(paused.next, undefined);
  assert.equal(schedule(state, ['a','b','c'], 2).next, 'c');
  assert.deepEqual(schedule(state, [], 2).retained, { kept: [], pending: [] });
});

test('equivalent snapshots preserve identity and an empty rail stays eligible for sampling', () => {
  const live = stableSessions([], ['b','c','a']);
  assert.deepEqual(live, ['c','b','a']);
  assert.equal(stableSessions(live, ['a','b','c']), live);
  assert.notEqual(stableSessions(live, ['a','b','d']), live);
  assert.equal(ordered(live, []), live);
  assert.equal(ordered(live, ['project']), live);
  assert.deepEqual(ordered(live, ['a']), ['a','c','b']);
});

test('priority cannot introduce a session; pending starts are bounded, holds are not', () => {
  const live = ordered(['a','b','c','d'], ['x','b','b','c']);
  assert.deepEqual(live, ['b','c','a','d']);
  const full = { kept: ['b','c'], pending: ['b','c'] };
  assert.equal(schedule(full, live, 2).next, undefined);
  assert.equal(finish(full,'x'), full);
  const freed = finish(full, 'c');
  assert.equal(schedule(freed, live, 2).next, 'a');
  assert.deepEqual(freed.kept, ['b','c']);
  assert.deepEqual(schedule(full, ['c','d'], 2), {retained:{kept:['c'],pending:['c']},next:'d'});
  assert.equal(schedule(finish(freed,'b'), live, 1).next,'a');
});
