import test from 'node:test';
import assert from 'node:assert/strict';
import {widgetFences} from './fences.ts';
const ref = '01234567-89ab-cdef-0123-456789abcdef@12';
const answer = '```text\n'+ref+'\n```\n\n~~~widget\n'+ref+'\n~~~';
test('cached plans isolate sessions and exact answers; preserve duplicate order', () => {
  const a = widgetFences('one','key',answer);
  assert.deepEqual(a.fences,[{code:ref,pinned:false},{code:ref,pinned:true}]);
  assert.equal(widgetFences('one','key',answer),a);
  assert.notEqual(widgetFences('two','key',answer),a);
  assert.deepEqual(widgetFences('one','key',answer.replaceAll(ref,'other')).fences,[]);
});
test('nested examples consume duplicate snippets without becoming widgets', () => {
  const widget = '~~~widget\n'+ref+'\n~~~';
  const quoted = widget.split('\n').map(l=>'> '+l).join('\n');
  const listed = '- '+widget.replaceAll('\n', '\n  ');
  const details = '<details>\n\n'+widget+'\n\n</details>';
  for (const example of [quoted, listed, details]) {
    const plan = widgetFences('s','q',example+'\n\n'+widget);
    assert.deepEqual(plan.fences,[{code:ref,pinned:false},{code:ref,pinned:true}], example);
  }
});
test('no widget promotion of literal outer fences', () => {
  assert.deepEqual(widgetFences('s','q','````markdown\n'+answer+'\n````').fences,[]);
});
