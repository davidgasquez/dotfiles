import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type AppProps, ArchiveIcon, type Command, useAction, useCommand, useLinks, useNarrowViewport, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { Drawer } from "@earendil-works/elanor-react";
import { usePlaceActs } from "@earendil-works/pi-roam/v1/web/sessions";
import { createElement, useRef } from "react";
import { messages, sessionKeys } from "./plugin.ts";

export const NO_READ = [] as const;
export const archive: Command = {
  id: sessionKeys.id("archive-current"), title: messages.message("archive"), icon: ArchiveIcon,
};

// A start screen, settings or inbox can still have the old session in its path.
// Let Coding parse the route: only an exact message shows a session at the app root.
export function archiveControl({ path, focus, root }: Pick<AppProps, "path" | "focus" | "root">, route: unknown) {
  const leaf = path.at(-1);
  const parent = path.at(-2);
  if (!parent || !leaf?.present || leaf.kind !== SessionWorkspace.name) return null;
  if (!route || typeof route !== "object" || !("kind" in route)) return null;
  const focused = focus?.kind === "workspace" &&
    (route.kind === "main" || route.kind === "side" || route.kind === "thing" || route.kind === "message");
  const rootMessage = focus === null && leaf.workspace === root && route.kind === "message";
  if (!focused && !rootMessage) return null;

  // Siblings share the parent's Move tick, but not the pending state of an archive.
  return createElement(ArchiveCurrent, { key: leaf.workspace, session: leaf.workspace, parent: parent.workspace });
}

function ArchiveCurrent({ session, parent }: { session: WorkspaceId; parent: WorkspaceId }) {
  const acts = usePlaceActs(session);
  const hold = useWorkspace(acts?.move && acts.parent === parent ? parent : undefined, NO_READ);
  const move = hold.kind === "ready" ? hold.held.can.move : undefined;
  const action = useAction(move);
  const links = useLinks();
  const narrow = useNarrowViewport();
  const close = useRef<HTMLButtonElement>(null);
  useCommand(archive, move ? () => {
    if (action.pending) return;
    return action.run(ctx => {
      // As in Coding's rail, close the drawer's history entry before replacing
      // the session's. Keep the granted call alive as the page moves away.
      if (close.current?.closest("[data-coding-drawer]")) close.current.click();
      links.replace({ kind: "workspace", workspace: parent });
      return move.archiveWorkspace({ workspace: session, archived: true }, ctx);
    });
  } : undefined);
  return narrow ? createElement(Drawer.Close, { ref: close, hidden: true }) : null;
}
