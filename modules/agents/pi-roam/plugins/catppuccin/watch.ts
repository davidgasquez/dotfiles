// Watch one live region. Observe only direct child changes on its ancestor
// chain so replacing the region rebinds us without watching sibling subtrees.
export function watchRegion(selector: string, bind: (node: HTMLElement | null) => void, attribute?: string) {
  let current: HTMLElement | null | undefined;
  const observer = new MutationObserver(locate);
  function locate() {
    if (current?.isConnected && current.matches(selector)) return;
    const node = document.querySelector<HTMLElement>(selector);
    if (current === node) return;
    current = node;
    observer.disconnect();
    if (node) {
      for (let p = node.parentElement; p; p = p.parentElement) {
        observer.observe(p, { childList: true });
      }
      if (attribute) observer.observe(node, { attributeFilter: [attribute] });
    } else {
      observer.observe(document.body, { childList: true, subtree: true, ...(attribute && {attributeFilter: [attribute]}) });
    }
    bind(node);
  }
  locate();
  return () => observer.disconnect();
}
