import { arr, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { plugin, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect } from "react";

// Like Coding's fold state: one list per parent, per person in this browser.
const order = plugin("david.sidebar").pageSlot<WorkspaceId[]>("order", {
  initial: [], stored: { version: 1, schema: arr(WorkspaceId) },
});

export function useProjectOrder(row: Element, workspace: WorkspaceId, project: boolean) {
  const item = row.parentElement;
  const list = item?.parentElement;
  const level = list?.closest<HTMLElement>("[data-coding-level]")?.dataset.codingLevel;
  const [ids, save] = usePageSlot(order, level);
  useLayoutEffect(() => {
    if (!project || !level || !item || !list) return;
    // Order the whole item, including its sessions. Leave React's DOM and mention drags alone.
    item.dataset.sidebarProject = workspace;
    const index = ids.indexOf(workspace);
    if (ids.length) item.style.order = String(index < 0 ? ids.length + 1 : index + 1);
    const events = new AbortController();
    const { signal } = events;
    row.addEventListener("dragstart", event => {
      if (!(event.target instanceof Element && event.target.closest("a[data-coding-row]"))) return;
      startDrag(item, list, signal, save);
    }, { signal });
    return () => {
      events.abort();
      delete item.dataset.sidebarProject;
      item.style.removeProperty("order");
    };
  }, [project, workspace, row, item, list, level, ids, save]);
}

function startDrag(item: HTMLElement, list: HTMLElement, signal: AbortSignal, save: (ids: WorkspaceId[]) => void) {
  const siblings = Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-sidebar-project]"))
    .sort((a, b) => Number(a.style.order) - Number(b.style.order));
  const drag = new AbortController();
  const options = { signal: AbortSignal.any([signal, drag.signal]) };
  let marked: HTMLElement | undefined;

  function clear() {
    if (marked) delete marked.dataset.sidebarDrop;
    marked = undefined;
  }

  function over(event: DragEvent) {
    const target = event.target as Node;
    const to = siblings.find(el => el.contains(target));
    if (!to || to === item) return clear();
    event.preventDefault();
    const header = to.firstElementChild!.getBoundingClientRect();
    if (marked !== to) clear();
    marked = to;
    to.dataset.sidebarDrop = event.clientY < header.top + header.height / 2 ? "before" : "after";
  }

  options.signal.addEventListener("abort", clear, { once: true });
  item.addEventListener("dragend", () => drag.abort(), options);
  list.addEventListener("dragleave", event => {
    if (!list.contains(event.relatedTarget as Node | null)) clear();
  }, options);
  list.addEventListener("dragover", over, options);
  list.addEventListener("drop", event => {
    over(event);
    if (!marked) return;
    const next = siblings.filter(el => el !== item);
    const at = next.indexOf(marked) + (marked.dataset.sidebarDrop === "after" ? 1 : 0);
    next.splice(at, 0, item);
    save(next.map(el => el.dataset.sidebarProject as WorkspaceId));
  }, options);
}
