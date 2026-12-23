import { IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { messages, Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { AddIcon, createPortal, MakeElsewhere, useMessages, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections, type RailModel } from "@earendil-works/pi-roam/v1/web/coding";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { sidebarPlugin } from "./plugin.ts";
import "./sidebar.css";

const NewSession = memo(function NewSession({ source, workspace }: { source: RailModel["source"]; workspace: WorkspaceId }) {
  const { t } = useMessages(messages);
  const start = useRegistry(MakeElsewhere)?.get(SessionWorkspace.name);
  const facts = source.useFacts(workspace);
  if (!start || facts.kind !== "ready" || facts.value.kind !== Project.name ||
      !facts.value.makes.includes(SessionWorkspace.name)) return null;

  const label = `${t("newSession")}: ${facts.value.name}`;
  return (
    <IconButton data-sidebar-new-session="" aria-label={label} title={label}
      density="compact" hierarchy="tertiary" onClick={() => start.open(workspace)}>
      <AddIcon />
    </IconButton>
  );
});

const place = '[data-coding-item-of="place"]';
const foldButton = 'button[data-coding-fold]';

// A place can arrive inside a whole level, or swap its own line (desktop ↔ phone).
// Opening a level of only sessions changes neither, even though each has a menu.
function placesChanged({ target, addedNodes, removedNodes }: MutationRecord) {
  const changed = (node: Node) => node instanceof Element && (
    node.matches(place) || node.querySelector(place) ||
    (target instanceof Element && target.matches(place) && node.querySelector(`:scope > ${foldButton}`))
  );
  return Array.from(addedNodes).some(changed) || Array.from(removedNodes).some(changed);
}

// Coding has one row look per kind (Project Icons owns the project's). Share
// the menu's reveal group instead, including its hover and keyboard behavior.
function ProjectActions({ model }: { model: RailModel }) {
  const marker = useRef<HTMLSpanElement>(null);
  const [targets, setTargets] = useState<{ workspace: WorkspaceId; group: Element }[]>([]);
  useLayoutEffect(() => {
    const rail = marker.current?.closest("[data-coding-rail]");
    if (!rail) return;
    const update = () => {
      const next: typeof targets = [];
      for (const fold of rail.querySelectorAll<HTMLElement>(`${place} > * > ${foldButton}`)) {
        const workspace = fold.dataset.codingFold as WorkspaceId;
        const group = fold.parentElement?.querySelector("[data-coding-more]")?.parentElement;
        if (workspace && group) next.push({ workspace, group });
      }
      setTargets(prev => prev.length === next.length && next.every(({ workspace, group }, i) =>
        prev[i]?.workspace === workspace && prev[i]?.group === group) ? prev : next);
    };
    const observer = new MutationObserver(changes => {
      if (changes.some(placesChanged)) update();
    });
    observer.observe(rail, { childList: true, subtree: true });
    update();
    return () => observer.disconnect();
  }, []);
  return <>
    <span hidden ref={marker} />
    {targets.map(({ workspace, group }) => createPortal(<NewSession source={model.source} workspace={workspace} />, group, workspace))}
  </>;
}

export default defineFacet((_host, self) => {
  self.contribute(CodingRailSections, [
    { slot: "header", part: sidebarPlugin.id("project-actions"), order: 30, component: ProjectActions },
  ]);
});
