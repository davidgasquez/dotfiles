import { type BlockNode, type ListItemNode, type PhrasingNode, githubTags, parse } from '@earendil-works/elanor-markdown/core';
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
  // Match the DOM's source order. Nested examples consume snippets too, but
  // only closed, top-level widget fences may replace one.
  function collect(nodes: readonly (BlockNode | ListItemNode | PhrasingNode)[], topLevel = false) {
    for (const node of nodes) {
      if (node.type === 'codeBlock' && parseReference(node.code)) {
        fences.push({code: node.code, pinned: topLevel && node.language === 'widget' && !node.open});
      } else if (node.type === 'blockquote' || node.type === 'list' || node.type === 'listItem' || node.type === 'element') {
        collect(node.children);
      }
    }
  }
  collect(parse(markdown, {allowedTags: githubTags}), true);
  const plan = {markdown, fences};
  if (typeof WeakRef !== 'undefined') {
    recent.set(id, new WeakRef(plan));
    if (recent.size > 48) recent.delete(recent.keys().next().value!);
  }
  return plan;
}
