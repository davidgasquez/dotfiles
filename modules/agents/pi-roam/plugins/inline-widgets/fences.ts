import { githubTags, parse } from '@earendil-works/elanor-markdown/core';
import { parseReference } from './reference.ts';

type Fence = {code: string; pinned: boolean};
type Plan = {markdown: string; fences: readonly Fence[]};
// A short trip to another chat needn't parse the same answer a second time
// just for the inline widget footer. Never pin the answer, DOM or a frame URL.
// A miss (including GC) always goes through Elanor's complete Markdown parser.
const recent = new Map<string, WeakRef<Plan>>();
export function widgetFences(session: string, key: string, markdown: string): Plan {
  const id = `${session}/${key}`;
  const cached = recent.get(id)?.deref();
  if (cached?.markdown === markdown) return cached;
  const fences: Fence[] = [];
  for (const block of parse(markdown, {allowedTags: githubTags})) {
    if (block.type !== 'codeBlock' || !parseReference(block.code)) continue;
    // Ordinary code blocks consume matching snippets too, in source order.
    fences.push({code: block.code, pinned: block.language === 'widget' && !block.open});
  }
  const plan = {markdown, fences};
  if (typeof WeakRef !== 'undefined') {
    recent.set(id, new WeakRef(plan));
    if (recent.size > 48) recent.delete(recent.keys().next().value!);
  }
  return plan;
}
