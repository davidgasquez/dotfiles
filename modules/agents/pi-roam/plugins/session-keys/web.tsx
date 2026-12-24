import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { AddIcon, ArrowDownwardIcon, ArrowUpwardIcon, type Command, command, FolderOpenIcon, homePath, navigate, pageHold, useAction, useCommand, useHeld, useLinks, useMe, usePageView } from "@earendil-works/pi-roam/v1/web";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { CodingRailActions, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useRef } from "react";
import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { step } from "./step.ts";
import { archive, archiveControl, NO_READ } from "./archive.ts";
import { copySession } from "./copy.ts";
import { DesktopProject, messages, sessionKeys } from "./plugin.ts";

const scratch: Command = {
  id: sessionKeys.id("scratch"), title: messages.message("scratch"), icon: AddIcon, keys: ["ctrl+alt+n"],
};
const project: Command = {
  id: sessionKeys.id("desktop-project"), title: messages.message("project"), icon: FolderOpenIcon, keys: ["ctrl+alt+p"],
};

// Modal scopes still walk to page handlers. Check at invocation, including
// popups that left focus in the editor and excluding the kept, closed drawer.
function overlayOpen() {
  return [...document.querySelectorAll(':modal, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"]')]
    .some(node => node.checkVisibility() && !node.matches('[data-coding-drawer-kept]:not([data-coding-drawer])'));
}

function DesktopShortcuts() {
  useCommand(scratch, () => {
    if (!overlayOpen()) navigate(homePath([], CodingApp));
  });
  const links = useLinks();
  const me = useMe();
  const request = useHeld(DesktopProject, me?.kind === "person" && me.owner ? {} : undefined, NO_READ);
  const held = request.kind === "ready" ? request.held : undefined;
  const action = useAction(held);
  useCommand(project, held ? async () => {
    if (action.pending || overlayOpen()) return;
    const result = await action.run(ctx => held.plain.take({}, ctx));
    if (result.kind === "done" && result.value && !overlayOpen()) links.open({ kind: "workspace", workspace: result.value });
    return result;
  } : undefined);
  return null;
}

const next: Command = {
  id: sessionKeys.id("next"), title: messages.message("next"), icon: ArrowDownwardIcon, repeats: true, keys: ["ctrl+tab", "ctrl+alt+down"],
};
const previous: Command = {
  id: sessionKeys.id("previous"), title: messages.message("previous"), icon: ArrowUpwardIcon, repeats: true, keys: ["ctrl+shift+tab", "ctrl+alt+up"],
};

function SessionKeys() {
  const marker = useRef<HTMLSpanElement>(null);
  const page = useDrawnPage(usePageView());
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
