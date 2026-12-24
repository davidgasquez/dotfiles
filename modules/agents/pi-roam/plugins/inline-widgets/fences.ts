import { type BlockNode, type ListItemNode, type PhrasingNode, githubTags, parse } from '@earendil-works/elanor-markdown/core';
import { parseReference } from './reference.ts';

// Cheap gate only; let the parser decide nesting, language and closure.
export const widgetStart = /^ {0,3}(?:`{3,}|~{3,})[ \t]*widget(?:[ \t]|$)/m;

type Fence = {code: string; pinned: boolean; ref: NonNullable<ReturnType<typeof parseReference>>};
export function widgetFences(markdown: string) {
  const fences: Fence[] = [];
  // Nested examples consume snippets too, in source order.
  function collect(nodes: readonly (BlockNode | ListItemNode | PhrasingNode)[], topLevel = false) {
    for (const node of nodes) {
      if (node.type === 'codeBlock') {
        const ref = parseReference(node.code);
        if (ref) fences.push({code: node.code, ref, pinned: topLevel && node.language === 'widget' && !node.open});
      } else if (node.type === 'blockquote' || node.type === 'list' || node.type === 'listItem' || node.type === 'element') {
        collect(node.children);
      }
    }
  }
  collect(parse(markdown, {allowedTags: githubTags}), true);
  return fences;
}
