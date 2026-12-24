import { Pi, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { messages as coding, Project } from "@earendil-works/pi-roam/v1/coding";
import { createPortal, useLocate, useMessages, useNames, useNarrowViewport, usePageView, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { type CodingScreenTitleProps, type RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { useLayoutEffect, useRef, useState } from "react";
import { TitleBarTitle } from "@earendil-works/pi-roam/v1/web/chrome";
import { markOf, reasonOf, SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import type { Target } from "./contract.web.ts";
import { Logo } from "./logo.tsx";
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

function Status({ workspace }: { workspace: WorkspaceId }) {
  const held = useWorkspace(workspace, ["activity"] as const);
  if (held.kind !== "ready") return null;
  const row = { ...held.held.data.activity, marks: {} };
  const status = markOf(row);
  return status === "idle" ? null : <SessionMark status={status} reason={reasonOf(row)} />;
}

export function ScreenTitle({ shows, BuiltIn }: CodingScreenTitleProps) {
  const narrow = useNarrowViewport();
  const names = useNames();
  const located = useLocate(shows.kind === "session" ? { kind: "workspace", workspace: shows.session } : shows.target);
  if (located.kind !== "ready" || located.placement !== "workspace") return <BuiltIn shows={shows} />;
  const { row, path } = located;
  const session = shows.kind === "session";
  const parent = path.at(-2);
  const project = session ? parent : row;
  if (project?.kind !== Project.name || (session && !narrow)) return <BuiltIn shows={shows} />;
  return <TitleBarTitle
    icon={<><Logo target={project} />{session && <Status workspace={row.workspace} />}</>}
    subtitle={parent && parent.kind !== Pi.name ? names.place(parent.kind, parent.name) : undefined}
    title={<span className={styles.name} data-coding-title={session ? "session" : "workspace"}>{names.place(row.kind, row.name)}</span>}
  />;
}

// Only the place picker lacks a slot. Ignore triggers with a custom label
// ("Choose a place") instead of a leading kind icon.
const surfaces = "[data-coding-where],[data-command-row]";
const keys = new WeakMap<HTMLElement, number>();
let serial = 0;
function snapshot() {
  return Array.from(document.querySelectorAll<HTMLElement>(surfaces), node => {
    if (!keys.has(node)) keys.set(node, ++serial);
    const icon = node.firstElementChild?.matches('svg,[aria-hidden="true"]:not([data-project-icon])');
    return { node, key: String(keys.get(node)), where: icon && node.dataset.codingWhere, label: node.dataset.commandRow };
  });
}
function useSurfaces() {
  const [nodes, setNodes] = useState<ReturnType<typeof snapshot>>([]);
  useLayoutEffect(() => {
    function update() {
      const next = snapshot();
      setNodes(old => old.length === next.length && next.every(({ node, where, label }, i) =>
        old[i].node === node && old[i].where === where && old[i].label === label) ? old : next);
    }
    const relevant = (node: Node) => node instanceof Element && (node.matches(surfaces) || !!node.querySelector(surfaces));
    const observer = new MutationObserver(changes => {
      for (const change of changes) {
        if (change.target instanceof Element && change.target.closest("[data-transcript-scroller],[data-composer]")) continue;
        if (change.type === "attributes" || (change.target instanceof Element && change.target.matches(surfaces)) || Array.from(change.addedNodes).some(relevant) || Array.from(change.removedNodes).some(relevant)) {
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

function Extras() {
  const nodes = useSurfaces();
  const { t } = useMessages(coding);
  const where = nodes.find(n => n.where)?.where;
  let projects: ReturnType<typeof visibleProjects> | undefined;
  return nodes.map(({ node, key, where: id, label }) => {
    if (id) return createPortal(<Where id={id as WorkspaceId} />, node, key);
    if (!label || label === t("noProject") || label === t("newProject") || label === t("chooseAFolder")) return null;
    const group = node.closest("[data-command-group]");
    if (group?.firstElementChild?.textContent !== t("whereTitle")) return null;
    const project = (projects ??= visibleProjects()).get(label);
    if (!project) return null;
    return createPortal(<Logo target={project} className={where === project.workspace ? styles.checked : styles.leading} />, node, key);
  });
}

export function Surfaces() {
  const page = useDrawnPage(usePageView());
  return page.kind === "app" && page.app.id === "pi.coding.app" ? <Extras /> : null;
}
