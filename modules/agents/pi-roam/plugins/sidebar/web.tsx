import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { AddIcon, createPortal, MakeElsewhere, useComponent, useMessages, useNarrowViewport, useRegistry, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections, type RailModel } from "@earendil-works/pi-roam/v1/web/coding";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { LocalRows } from "./contract.web.ts";
import { useProjectOrder } from "./order.ts";
import { messages, sidebarPlugin } from "./plugin.ts";
import "./sidebar.css";

const ProjectRow = memo(function ProjectRow({
  source, workspace, row, group, occupied,
}: { source: RailModel["source"]; workspace: WorkspaceId; row: Element; group: Element; occupied: boolean }) {
  const { t } = useMessages(messages);
  const narrow = useNarrowViewport();
  const start = useRegistry(MakeElsewhere)?.get(SessionWorkspace.name);
  const facts = source.useFacts(workspace);
  const project = facts.kind === "ready" && facts.value.kind === Project.name;
  useProjectOrder(row, workspace, project);

  // Read live children even when folded. Pinned sessions still count; archived ones aren't children.
  const level = useWorkspace(project ? workspace : undefined, ["children"] as const);
  const empty = level.kind === "ready" && !level.held.data.children.rows.some(child => child.kind === SessionWorkspace.name) && !occupied;
  useLayoutEffect(() => {
    const item = row.parentElement;
    if (!project || !item) return;
    if (empty) {
      item.hidden = true;
      return () => { item.hidden = false; };
    }
    return () => {
      // Check before Coding unmounts the session and its portalled menu. Its own
      // focus handoff runs in a microtask and may pick a now-hidden project.
      if (!item.contains(document.activeElement) && !item.querySelector("[data-popup-open]")) return;
      requestAnimationFrame(() => {
        if (!item.hidden || !item.isConnected) return;
        if (document.activeElement !== document.body && !item.contains(document.activeElement)) return;
        item.closest("[data-coding-rail]")?.querySelector<HTMLElement>("[data-coding-archive-fold]")?.focus();
      });
    };
  }, [empty, project, row]);

  const ready = !!(start && project && facts.value.makes.includes(SessionWorkspace.name));
  useLayoutEffect(() => {
    if (!ready) return;
    group.setAttribute("data-sidebar-has-new", "");
    row.setAttribute("data-sidebar-with-new", "");
    return () => {
      group.removeAttribute("data-sidebar-has-new");
      row.removeAttribute("data-sidebar-with-new");
    };
  }, [ready, group, row]);
  if (!ready) return null;

  const label = t("newSession", facts.value.name);
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={
        <IconButton data-sidebar-new-session="" aria-label={label}
          density={narrow ? "default" : "compact"} hierarchy="tertiary" onClick={() => start.open(workspace)} />
      }>
        <AddIcon />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner><Tooltip.Popup>{label}</Tooltip.Popup></Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
});

const place = '[data-coding-item-of="place"]';
const foldButton = 'button[data-coding-fold]';

// Only Coding place rows with the original two-span FoldLead (icon + arrow).
// Stamping a data attribute here avoids :first-child/:last-child inside :has(),
// which disables Blink's fast invalidation sets across the whole document.
function hasTwoSpanLead(fold: HTMLElement) {
  return fold.children.length === 2 &&
    fold.children[0]?.tagName === "SPAN" &&
    fold.children[1]?.tagName === "SPAN" &&
    fold.children[1].hasAttribute("aria-hidden");
}

// A place can arrive inside a whole level, or swap its own line (desktop ↔ phone).
// Opening a level of only sessions changes neither, even though each has a menu.
function placesChanged({ target, addedNodes, removedNodes }: MutationRecord) {
  const changed = (node: Node) => node instanceof Element && (
    node.matches(place) || node.querySelector(place) ||
    (target instanceof Element && target.matches(place) && node.querySelector(`:scope > ${foldButton}`))
  );
  for (const node of addedNodes) if (changed(node)) return true;
  for (const node of removedNodes) if (changed(node)) return true;
  return false;
}

// Coding has one row look per kind (Project Icons owns the project's). Share
// the menu's reveal group instead, including its hover and keyboard behavior.
function ProjectActions({ model }: { model: RailModel }) {
  const Extra = useComponent(LocalRows);
  const [lists, setLists] = useState(new Map<WorkspaceId, Element>());
  const marker = useRef<HTMLSpanElement>(null);
  const [targets, setTargets] = useState<{ workspace: WorkspaceId; row: Element; group: Element }[]>([]);
  useLayoutEffect(() => {
    const rail = marker.current?.closest("[data-coding-rail]");
    if (!rail) return;
    const marked = new Set<Element>();
    const update = () => {
      const next: typeof targets = [];
      const seen = new Set<Element>();
      for (const fold of rail.querySelectorAll<HTMLElement>(`${place} > * > ${foldButton}`)) {
        const row = fold.parentElement;
        if (row && hasTwoSpanLead(fold)) {
          seen.add(row);
          if (!marked.has(row)) {
            row.setAttribute("data-sidebar-place-row", "");
            marked.add(row);
          }
        }
        const workspace = fold.dataset.codingFold as WorkspaceId;
        const group = row?.querySelector("[data-coding-more]")?.parentElement;
        if (workspace && row && group) next.push({ workspace, row, group });
      }
      for (const row of marked) {
        if (!seen.has(row)) {
          row.removeAttribute("data-sidebar-place-row");
          marked.delete(row);
        }
      }
      setTargets(prev => prev.length === next.length && next.every(({ workspace, row, group }, i) =>
        prev[i]?.workspace === workspace && prev[i]?.row === row && prev[i]?.group === group) ? prev : next);
    };
    // A fold can replace just the nested list. Reuse the rail observer without
    // rescanning project menus or moving any of Coding's own rows.
    const levels = "[data-coding-level]";
    const updateLists = () => {
      const next = new Map<WorkspaceId, Element>();
      for (const list of rail.querySelectorAll(`${levels} > ul`)) {
        next.set(list.parentElement!.getAttribute("data-coding-level") as WorkspaceId, list);
      }
      setLists(next);
    };
    const changedLevel = (node: Node) => node instanceof Element && (node.matches(levels) || node.querySelector(levels));
    const observer = new MutationObserver(changes => {
      if (changes.some(placesChanged)) update();
      if (Extra && changes.some(change => [...change.addedNodes, ...change.removedNodes].some(changedLevel))) updateLists();
    });
    observer.observe(rail, { childList: true, subtree: true });
    update();
    if (Extra) updateLists();
    return () => {
      observer.disconnect();
      for (const row of marked) row.removeAttribute("data-sidebar-place-row");
    };
  }, [Extra]);
  const actions = (occupied?: ReadonlySet<WorkspaceId>) => targets.map(({ workspace, row, group }) => createPortal(
    <ProjectRow source={model.source} workspace={workspace} row={row} group={group} occupied={!!occupied?.has(workspace)} />, group, workspace,
  ));
  return <>
    <span hidden ref={marker} />
    {Extra ? <Extra lists={lists}>{actions}</Extra> : actions()}
  </>;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(CodingRailSections, [
    { slot: "header", part: sidebarPlugin.id("project-actions"), order: 30, component: ProjectActions },
  ]);
});
