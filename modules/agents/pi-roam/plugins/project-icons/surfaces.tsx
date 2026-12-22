import { type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { messages as coding, Project } from "@earendil-works/pi-roam/v1/coding";
import { createPortal, useMessageText, usePageView, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { type RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { useLayoutEffect, useRef, useState } from "react";
import { Logo, type Target } from "./logo.tsx";
import styles from "./icons.module.css";

// Keep Pi's original fold control and link (keyboard, drag, context menu and
// rename). Put the image into the link, outside the fold's hover swap.
export function ProjectIcon({ row }: {row: RailRow}) {
  const marker = useRef<HTMLSpanElement>(null);
  const [link, setLink] = useState<HTMLElement | null>();
  useLayoutEffect(() => {
    const parent = marker.current?.closest("[data-coding-fold]")?.parentElement;
    setLink(parent?.querySelector<HTMLElement>(":scope > a[data-coding-row]") ?? null);
  }, [row.workspace]);
  return <>
    <span ref={marker} className={styles.marker}>{link === null && <Logo target={row} />}</span>
    {link && createPortal(<Logo target={row} className={styles.leading} />, link)}
  </>;
}

// Coding exposes no icon slot on the Work on button, command rows or title.
// Bind only to these marked surfaces and let React release all portals on reload.
const surfaces = "[data-coding-where],[data-ctp-path],[data-title-bar-title],[data-command-row]";
function useSurfaces() {
  const [nodes, setNodes] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    function update() { setNodes(Array.from(document.querySelectorAll<HTMLElement>(surfaces))); }
    const relevant = (node: Node) => node instanceof Element && (node.matches(surfaces) || !!node.querySelector(surfaces));
    const observer = new MutationObserver(changes => {
      for (const change of changes) {
        if (change.target instanceof Element && change.target.closest("[data-transcript-scroller],[data-composer]")) continue;
        if (change.type === "attributes" || Array.from(change.addedNodes).some(relevant) || Array.from(change.removedNodes).some(relevant)) {
          update(); break;
        }
      }
    });
    observer.observe(document.body, {subtree: true, childList: true, attributeFilter: ["data-coding-where", "data-command-row"]});
    update();
    return () => observer.disconnect();
  }, []);
  return nodes;
}

function Where({id}: {id: WorkspaceId}) {
  const hold = useWorkspace(id, ["info"] as const);
  const info = hold.kind === "ready" ? hold.held.data.info : undefined;
  return info?.kind === Project.name ? <Logo target={info} className={styles.leading} /> : null;
}

// The project picker gives only a label, not a workspace ID. Match it only
// inside the project group, and skip names shared by more than one project.
function visibleProjects() {
  const projects = new Map<string, Target | null>();
  for (const el of document.querySelectorAll<HTMLElement>("a[data-coding-row]:has(> [data-project-icon])")) {
    const name = el.querySelector("[data-coding-row-name]")?.textContent;
    const workspace = el.dataset.codingRow as WorkspaceId;
    if (!name || !workspace) continue;
    projects.set(name, projects.has(name) && projects.get(name)?.workspace !== workspace ? null : {name, workspace});
  }
  return projects;
}

function Extras({path}: {path: readonly (Target & {kind:string})[]}) {
  const nodes = useSurfaces();
  const text = useMessageText();
  const leaf = path.at(-1);
  const parent = path.at(-2);
  const where = nodes.find(n => n.hasAttribute("data-coding-where"))?.dataset.codingWhere;
  let projects: ReturnType<typeof visibleProjects> | undefined;
  return nodes.map((node, i) => {
    if (node.dataset.codingWhere) return createPortal(<Where id={node.dataset.codingWhere as WorkspaceId} />, node, `where${i}`);
    if (node.dataset.commandRow) {
      const group = node.closest("[data-command-group]");
      if (group?.firstElementChild?.textContent !== text(coding.message("whereTitle"))) return null;
      const project = (projects ??= visibleProjects()).get(node.dataset.commandRow);
      if (!project) return null;
      return createPortal(<Logo target={project} className={where === project.workspace ? styles.checked : styles.leading} />, node, `pick${i}`);
    }
    if (node.hasAttribute("data-ctp-path") && parent?.kind === Project.name &&
        node.closest<HTMLElement>("[data-coding-session]")?.dataset.codingSession === leaf?.workspace) {
      return createPortal(<Logo target={parent} className={styles.leading} />, node, `crumb${i}`);
    }
    if (node.hasAttribute("data-title-bar-title")) {
      const project = leaf?.kind === Project.name && node.querySelector('[data-coding-title="workspace"]') ? leaf :
        parent?.kind === Project.name && node.querySelector('[data-coding-title="session"]') ? parent : null;
      if (project) return createPortal(<Logo target={project} className={styles.title} />, node, `title${i}`);
    }
    return null;
  });
}

export function Surfaces() {
  const page = useDrawnPage(usePageView());
  return page.kind === "app" && page.app.id === "pi.coding.app" ? <Extras path={page.path} /> : null;
}
