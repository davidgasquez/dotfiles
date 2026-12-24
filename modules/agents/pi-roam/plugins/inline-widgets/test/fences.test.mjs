import test from 'node:test';
import assert from 'node:assert/strict';
import {widgetFences, widgetStart} from '../fences.ts';
const ref = '01234567-89ab-cdef-0123-456789abcdef@12';
const answer = '```text\n'+ref+'\n```\n\n~~~widget\n'+ref+'\n~~~';
const expected = [false,true].map(pinned => ({code:ref,pinned,ref:{widget:ref.split('@')[0],version:12}}));
test('preserves duplicate order and allows CommonMark indentation and longer fences', () => {
  assert.deepEqual(widgetFences(answer),expected);
  for (const start of ['   ~~~~~ widget', '  ````\twidget']) {
    assert.ok(widgetStart.test(start));
    assert.deepEqual(widgetFences(start+'\n'+ref+'\n'+start.trim().split(/\s/)[0]),expected.slice(1));
  }
});
test('nested examples consume duplicate snippets without becoming widgets', () => {
  const widget = '~~~widget\n'+ref+'\n~~~';
  const quoted = widget.split('\n').map(l=>'> '+l).join('\n');
  const listed = '- '+widget.replaceAll('\n', '\n  ');
  const details = '<details>\n\n'+widget+'\n\n</details>';
  for (const example of [quoted, listed, details]) {
    const plan = widgetFences(example+'\n\n'+widget);
    assert.deepEqual(plan,expected, example);
  }
});
test('no widget promotion of literal outer fences', () => {
  assert.deepEqual(widgetFences('````markdown\n'+answer+'\n````'),[]);
});
