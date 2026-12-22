import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ArchiveIcon, type Command, command, useAction, useCommand, usePageView, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useRef } from "react";
import { copySession } from "./copy.ts";
import { messages, sessionKeys } from "./plugin.ts";

const next: Command = {
  id: sessionKeys.id("next"), title: messages.message("next"), keys: ["ctrl+tab", "ctrl+alt+down"],
};
const previous: Command = {
  id: sessionKeys.id("previous"), title: messages.message("previous"), keys: ["ctrl+shift+tab", "ctrl+alt+up"],
};

const archive: Command = {
  id: sessionKeys.id("archive-current"), title: messages.message("archive"), icon: ArchiveIcon,
};

// A new-session screen, settings or inbox can still have the old session in its path.
// Only enable the command on the session itself, its panes, or an exact message.
function useArchiveCurrent() {
  const page = usePageView();
  const leaf = page.kind === "app" && page.focus?.kind === "workspace" &&
    [undefined, "~side", "~thing", "~c"].includes(page.piece[0]) ? page.path.at(-1) : undefined;
  const session = leaf?.kind === SessionWorkspace.name ? leaf.workspace : undefined;
  const current = useWorkspace(session, ["info"] as const);
  const info = current.kind === "ready" ? current.held.data.info : undefined;
  const parent = useWorkspace(info?.parent ?? undefined, [] as const);
  const held = parent.kind === "ready" ? parent.held : undefined;
  const action = useAction(held);
  const move = held?.can.move;
  useCommand(archive, session && info?.workspace === session && move
    ? () => action.run(ctx => move.archiveWorkspace({ workspace: session, archived: true }, ctx))
    : undefined);
}

// Read the live list on demand: pinned rows, open projects, loaded pages and current sort order.
// Opening the existing link follows exactly the route Pi generated for that row.
function step(marker: HTMLElement | null, direction: 1 | -1) {
  const rail = marker?.closest("[data-coding-rail]");
  if (!rail) return;
  const rows = Array.from(rail.querySelectorAll<HTMLAnchorElement>(
    '[data-coding-pinned-item] a[data-coding-row][href], [data-coding-item-of="session"] a[data-coding-row][href]',
  ));
  if (!rows.length) return;
  const index = rows.findIndex(row => row.getAttribute("aria-current") === "page");
  const start = index < 0 && direction < 0 ? 0 : index;
  const target = rows[(start + direction + rows.length) % rows.length];
  if (!target || target === rows[index]) return;
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
  target.click();
}

function SessionKeys() {
  const marker = useRef<HTMLSpanElement>(null);
  useArchiveCurrent();
  useCommand(next, () => step(marker.current, 1));
  useCommand(previous, () => step(marker.current, -1));
  return <span hidden ref={marker} />;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  command(self, next);
  command(self, previous);
  command(self, archive);
  self.contribute(CodingRailActions, [copySession]);
  self.contribute(CodingRailSections, [
    { slot: "header", part: sessionKeys.id("bindings"), order: 20, component: SessionKeys },
  ]);
});
