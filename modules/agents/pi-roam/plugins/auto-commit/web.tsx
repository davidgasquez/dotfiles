import { useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, sessionOf, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { AgentConversation, type SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  command, ConfirmSheet, createPortal, pageHold, TaskAltIcon, useCommandKeys,
  useHeld, useMessages, useNarrowViewport, usePageSlot, usePageView, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { autoCommit, messages } from "./plugin.ts";
import { commit, commitSlot, registerSlash } from "./slash.tsx";
import "./toolbar.css";

const NO_READ = [] as const;
const ACTIVITY = ["activity"] as const;

// Only the main agent can spawn a subagent. Send a normal, visible request without touching the draft.
const request = `Auto-commit: spawn one Pi subagent with forked context to review, commit and push changes in this session’s repository. Pass it these rules. Do not commit or push yourself, even if subagents are unavailable.
Follow repository instructions and hooks. Review status and diffs. If anything is staged, commit only the reviewed index as-is. Otherwise stage only specific reviewed changes from this session. Leave unrelated work untouched. Recheck the staged diff before committing. Stop on conflicts, concurrent edits, secrets, unrelated staged work, unclear scope or nothing to commit. Make one new commit. Never amend or discard changes.
Only after a successful commit, push that exact commit to the current branch’s configured remote upstream. Verify the branch and HEAD are unchanged since committing and the remote tip is the new commit’s parent. Use an explicit remote and single refspec. Never force-push, push tags or other commits, or change tracking. If verification fails, the upstream is missing or the push fails, leave the commit local and explain why.
Wait for the subagent and report the commit hash and subject, push destination and outcome, or why it stopped.`;

// Phones: next to the session heading, after any project logo and subtitle.
// Desktop: next to + in the transcript's tab strip. Keep the title-bar item
// as the fallback for hosts without a visible title or tab strip.
function useToolbar(session: SessionId) {
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const narrow = useNarrowViewport();
  useLayoutEffect(() => {
    const selector = narrow
      ? '[data-standalone-phone-bar] [data-title-bar-title] > :has(> h1 [data-coding-title="session"])'
      : `[data-coding-session="${CSS.escape(session)}"] [data-pane-tabs]:has([data-pane-tab="transcript"]) > [data-pane-group-end]`;
    const observer = new MutationObserver(find);
    const resize = new ResizeObserver(find);
    function find() {
      observer.disconnect();
      const end = document.querySelector<HTMLElement>(selector);
      const root = document.querySelector(narrow ? '[data-title-bar-slot="title"]' : '[data-coding-app]');
      // Roam hides the title line in a crowded phone bar. Fall back to the
      // independent title-bar item while the line has no layout box.
      if (narrow && root) resize.observe(root);
      setToolbar(narrow && !end?.getClientRects().length ? null : end);
      if (!end) {
        if (root) observer.observe(root, { childList: true, subtree: true });
        return;
      }
      for (let node = end.parentElement; node && node !== document.body; node = node.parentElement) {
        observer.observe(node, { childList: true });
        if (node === root) break;
      }
      const tabs = end.parentElement?.querySelector('[role="tablist"]');
      if (tabs) observer.observe(tabs, { childList: true });
    }
    find();
    return () => { observer.disconnect(); resize.disconnect(); };
  }, [session, narrow]);
  return toolbar;
}

function CommitButton({ session }: { session: SessionId }) {
  const toolbar = useToolbar(session);
  const { t } = useMessages(messages);
  const where = useConversationLocation(session, undefined);
  const activity = useWorkspace(session, ACTIVITY);
  const machines = useMachines(session);
  const target = where.kind === "ready" && where.chosen ? { session, conversation: where.key } : undefined;
  const feed = useHeld(AgentConversation, target, NO_READ);
  const sender = feed.kind === "ready" ? feed.held.can.send : undefined;
  const facts = activity.kind === "ready" ? activity.held.data.activity : null;
  const summary = facts?.summary as SessionSummary | null;
  // A failed main can have working subagents. Bridge submit -> first report,
  // even when a short run's first report is already its final answer.
  const [submitted, setSubmitted] = useState<number>();
  const working = !facts || facts.attention === "working" || (summary?.busy ?? 0) > 0;
  useLayoutEffect(() => {
    if (submitted === undefined) return;
    if (working || submitted !== (summary?.answeredAt ?? 0)) { setSubmitted(undefined); return; }
    const timer = setTimeout(() => setSubmitted(undefined), 15_000);
    return () => clearTimeout(timer);
  }, [submitted, working, summary?.answeredAt]);
  const busy = working || submitted !== undefined;
  const keys = useCommandKeys(commit);
  const [dialog, setDialog] = usePageSlot(commitSlot, target ? `${session}:${target.conversation}` : "");
  const mode = !sender || !target ? "off" : busy ? "busy" : "ready";
  const ready = mode === "ready";
  const ask = () => { if (ready && dialog === "ready") setDialog("asking"); };
  const location = where.kind === "ready" ? where.chosen : null;
  const machine = machines.kind === "ready" ? machines.rows.find(row => row.machine === location?.machine)?.name : undefined;
  const requestId = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (dialog !== "asking") requestId.current = undefined;
  }, [dialog]);
  useLayoutEffect(() => {
    if (!target) return;
    setDialog(mode);
    return () => setDialog("off");
  }, [mode, location?.machine, location?.folder, target?.conversation, setDialog]);
  if (!sender || !location || activity.kind !== "ready") return null;

  const label = t(busy ? "busy" : "label");
  const button = <IconButton data-auto-commit="" aria-label={label} title={!busy && keys ? `${label} (${keys})` : label}
    hierarchy="tertiary" disabled={!ready || dialog !== "ready"} onClick={ask}>
    <TaskAltIcon />
  </IconButton>;
  return <>
    {toolbar ? createPortal(button, toolbar) : <TitleBarItem id={commit.id}>{button}</TitleBarItem>}
    {ready && dialog === "asking" && <ConfirmSheet
      title={t("title", location.folder, machine ?? location.machine)} text={t("detail")} act={t("confirm")} danger={false}
      onClose={() => setDialog(before => before === "asking" ? "ready" : before)}
      onConfirm={async ctx => {
        await sender.submit({ parts: [request], to: "agent", whenBusy: "followUp", requestId: requestId.current ??= uuidv7() }, ctx);
        setSubmitted(summary?.answeredAt ?? 0);
      }}
    />}
  </>;
}

function Header() {
  const page = usePageView();
  if (page.kind !== "app" || page.app.id !== "pi.coding.app" || page.target?.kind !== "workspace") return null;
  // An exact link at the app's own root names a session but has no focus.
  if (!page.focus && !(page.piece[0] === "~c" && page.piece[2] === "~entry")) return null;
  if (![undefined, "~side", "~thing", "~c"].includes(page.piece[0])) return null;
  const leaf = page.path.at(-1);
  if (leaf?.kind !== SessionWorkspace.name) return null;
  return <CommitButton key={leaf.workspace} session={sessionOf(leaf.workspace)} />;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  command(self, commit);
  registerSlash(self);
  pageHold(self, Header);
});
