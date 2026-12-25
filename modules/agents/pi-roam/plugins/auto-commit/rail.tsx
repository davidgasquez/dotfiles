import { type SessionId, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { createPortal, useMessages, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import type { RailAction } from "@earendil-works/pi-roam/v1/web/coding";
import { useLayoutEffect, useRef, useState } from "react";
import { CommitIcon } from "./commit-icon.tsx";
import { autoCommit, messages } from "./plugin.ts";

export function menuAction(choose: (session: SessionId) => void): RailAction {
  return {
    id: autoCommit.id("commit"), title: messages.message("menuLabel"), icon: CommitIcon, order: 70,
    appliesTo: row => row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name &&
      row.presence.kind === "present" && row.presence.attention !== "working" &&
      !(row.presence.summary as SessionSummary | null)?.busy,
    async run(row) { choose(sessionOf(row.workspace)); },
  };
}

const sessionRow = ':is([data-coding-item-of="session"], [data-coding-pinned-item]) > * > [data-coding-row]';

function changesRows(record: MutationRecord) {
  for (const nodes of [record.addedNodes, record.removedNodes]) {
    for (const node of nodes) {
      if (node instanceof Element && (node.matches("[data-coding-more]") || node.querySelector("[data-coding-more]"))) return true;
    }
  }
  return false;
}

// Coding owns the session row look. Share its desktop ⋯ reveal group without
// holding an agent or a conversation for every thread in the sidebar.
export function RailButtons({ choose }: { choose: (session: SessionId) => void }) {
  const marker = useRef<HTMLSpanElement>(null);
  const narrow = useNarrowViewport();
  const { t } = useMessages(messages);
  const [rows, setRows] = useState<{ group: Element; session: SessionId }[]>([]);
  useLayoutEffect(() => {
    const rail = marker.current?.closest("[data-coding-rail]");
    if (!rail || narrow) return;
    const update = () => {
      const next: typeof rows = [];
      for (const link of rail.querySelectorAll<HTMLElement>(sessionRow)) {
        const workspace = link.dataset.codingRow as WorkspaceId | undefined;
        const group = link.parentElement?.querySelector("[data-coding-more]")?.parentElement;
        if (workspace && group) next.push({ group, session: sessionOf(workspace) });
      }
      setRows(next);
    };
    const observer = new MutationObserver(records => {
      if (records.some(changesRows)) update();
    });
    observer.observe(rail, { childList: true, subtree: true });
    update();
    return () => observer.disconnect();
  }, [narrow]);
  if (narrow) return null;
  return <>
    <span hidden ref={marker} />
    {rows.map(({ group, session }) => createPortal(
      <button type="button" data-auto-commit="" aria-label={t("label")} title={t("label")}
        onClick={event => { if (event.detail < 2) choose(session); }}><CommitIcon /></button>, group, session,
    ))}
  </>;
}
