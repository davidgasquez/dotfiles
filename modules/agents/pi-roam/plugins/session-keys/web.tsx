import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { type Command, command, homePath, navigate, pageHold, useAction, useCommand, useHeld, useLinks, usePageView } from "@earendil-works/pi-roam/v1/web";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { CodingRailActions, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useRef } from "react";
import { archive, archiveControl } from "./archive.ts";
import { copySession } from "./copy.ts";
import { DesktopProject, messages, sessionKeys } from "./plugin.ts";

const scratch: Command = {
  id: sessionKeys.id("scratch"), title: messages.message("scratch"), keys: ["ctrl+alt+n"],
};
const project: Command = {
  id: sessionKeys.id("desktop-project"), title: messages.message("project"), keys: ["ctrl+alt+p"],
};

function DesktopShortcuts() {
  useCommand(scratch, () => navigate(homePath([], CodingApp)));
  const links = useLinks();
  const request = useHeld(DesktopProject, {}, [] as const);
  const held = request.kind === "ready" ? request.held : undefined;
  const action = useAction(held);
  useCommand(project, held && !action.pending ? () => {
    void action.overlap(ctx => held.plain.take({}, ctx)).then(result => {
      if (result.kind === "done" && result.value) links.open({ kind: "workspace", workspace: result.value });
    });
  } : undefined);
  return null;
}

const next: Command = {
  id: sessionKeys.id("next"), title: messages.message("next"), keys: ["ctrl+tab", "ctrl+alt+down"],
};
const previous: Command = {
  id: sessionKeys.id("previous"), title: messages.message("previous"), keys: ["ctrl+shift+tab", "ctrl+alt+up"],
};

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
  const page = usePageView();
  useCommand(next, () => step(marker.current, 1));
  useCommand(previous, () => step(marker.current, -1));
  return <span hidden ref={marker}>
    {page.kind === "app" && archiveControl(page, page.app.route?.parse(page.piece)?.value)}
  </span>;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  command(self, scratch);
  command(self, project);
  pageHold(self, DesktopShortcuts);
  command(self, next);
  command(self, previous);
  command(self, archive);
  self.contribute(CodingRailActions, [copySession]);
  self.contribute(CodingRailSections, [
    { slot: "header", part: sessionKeys.id("bindings"), order: 20, component: SessionKeys },
  ]);
});
