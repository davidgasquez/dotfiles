import { compactRail, mirrorTitleRow, steadyPanes } from "./compact.ts";
import { OpenMenu } from "@earendil-works/pi-roam/v1/web/commands";
import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useCommandKeys, useArchived, useNarrowViewport, type usePageView, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { watchRegion } from "./watch.ts";
import { memo, useInsertionEffect, useLayoutEffect, useRef, useState } from "react";

// Mirror Coding's root resolution. A rail rooted at a project must not say “No project”.
export function Rail({ page }: { page: Extract<ReturnType<typeof usePageView>, { kind: "app" }> }) {
  const narrow = useNarrowViewport();
  const pi = useWorkspace(narrow ? undefined : PI_WORKSPACE, ["info"] as const);
  if (narrow) return null;
  const global = pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
  const root = page.root ?? page.path[0]?.workspace ?? global;
  return root === undefined ? null : <RailDetails root={root} global={root === global} />;
}

// Share the native Archive's screen/list. Never fetch extra pages or report a partial total.
const RailDetails = memo(function RailDetails({ root, global }: { root: WorkspaceId; global: boolean }) {
  // Install before Pi measures the toolbar, including when starting collapsed.
  const patched = useRef(false);
  useInsertionEffect(() => {
    const restore = compactRail();
    const panes = steadyPanes();
    patched.current = !!restore;
    return () => { panes?.(); restore?.(); };
  }, []);
  const [rail, setRail] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let restore: (() => void) | undefined;
    const stop = watchRegion('[data-coding-sidebar] [data-coding-rail]', node => {
      restore?.();
      const app = node?.closest<HTMLElement>('[data-coding-app="desktop"]');
      restore = app && patched.current ? mirrorTitleRow(app) : undefined;
      setRail(node);
    });
    return () => { stop(); restore?.(); };
  }, []);
  const shortcut = useCommandKeys(OpenMenu);
  const archive = useArchived(root, { screen: "pi.coding.app" });
  const count = archive.kind === "ready" && !archive.moreAfter ? archive.rows.length : undefined;
  // Don't invalidate the whole document's inherited styles when a count changes.
  useLayoutEffect(() => {
    if (!rail) return;
    rail.toggleAttribute("data-ctp-global-rail", global);
    if (shortcut && shortcut.length <= 8) rail.style.setProperty("--rail-search-keys", JSON.stringify(shortcut));
    if (count !== undefined) rail.style.setProperty("--rail-archive-total", `"${count}"`);
    return () => {
      rail.removeAttribute("data-ctp-global-rail");
      rail.style.removeProperty("--rail-search-keys");
      rail.style.removeProperty("--rail-archive-total");
    };
  }, [rail, global, count, shortcut]);
  return null;
});
