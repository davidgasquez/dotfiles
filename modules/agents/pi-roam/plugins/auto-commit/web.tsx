import { useLayoutEffect, useState } from "react";
import { IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, sessionOf, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  type Command, command, ConfirmSheet, createPortal, pageHold, TaskAltIcon, useCommand, useCommandKeys,
  useHeld, useMessages, useNarrowViewport, usePageSlot, usePageView, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { autoCommit, messages } from "./plugin.ts";
import { commitSlot, registerSlash } from "./slash.tsx";
import "./toolbar.css";

const commit: Command = {
  id: autoCommit.id("commit"), title: messages.message("label"), icon: TaskAltIcon, keys: ["ctrl+shift+g"],
};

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
    function find() {
      observer.disconnect();
      const end = document.querySelector<HTMLElement>(selector);
      setToolbar(end);
      if (!end) {
        const root = narrow ? document.querySelector('[data-title-bar-slot="title"]') : null;
        observer.observe(root ?? document.body, { childList: true, subtree: true });
        return;
      }
      for (let node = end.parentElement; node; node = node.parentElement) {
        observer.observe(node, { childList: true });
      }
      const tabs = end.parentElement?.querySelector('[role="tablist"]');
      if (tabs) observer.observe(tabs, { childList: true });
    }
    find();
    return () => observer.disconnect();
  }, [session, narrow]);
  return toolbar;
}

function CommitButton({ session }: { session: SessionId }) {
  const toolbar = useToolbar(session);
  const { t } = useMessages(messages);
  const where = useConversationLocation(session, undefined);
  const activity = useWorkspace(session, ["activity"] as const);
  const target = where.kind === "ready" && where.chosen ? { session, conversation: where.key } : undefined;
  const feed = useHeld(AgentConversation, target, [] as const);
  const sender = feed.kind === "ready" ? feed.held.can.send : undefined;
  const busy = activity.kind !== "ready" || activity.held.data.activity.attention === "working";
  const keys = useCommandKeys(commit);
  const [dialog, setDialog] = usePageSlot(commitSlot, `${session}:${target?.conversation}`);
  const mode = !sender || !target ? "off" : busy ? "busy" : "ready";
  const ready = mode === "ready";
  const ask = () => setDialog("asking");
  useCommand(commit, ready && dialog === "ready" ? ask : undefined);
  const location = where.kind === "ready" ? where.chosen : null;
  useLayoutEffect(() => {
    setDialog(mode);
    return () => setDialog("off");
  }, [mode, location?.machine, location?.folder, target?.conversation, setDialog]);
  if (!sender || !location || activity.kind !== "ready") return null;

  const label = t(busy ? "busy" : "label");
  const button = <IconButton data-auto-commit="" aria-label={label} title={!busy && keys ? `${label} (${keys})` : label}
    hierarchy="tertiary" disabled={busy} onClick={ask}>
    <TaskAltIcon />
  </IconButton>;
  return <>
    {toolbar ? createPortal(button, toolbar) : <TitleBarItem id={commit.id}>{button}</TitleBarItem>}
    {ready && dialog === "asking" && <ConfirmSheet
      title={t("title", location.folder)} text={t("detail")} act={t("confirm")} danger={false}
      onClose={() => setDialog("ready")}
      onConfirm={ctx => sender.submit({ parts: [request], to: "agent", whenBusy: "followUp", requestId: uuidv7() }, ctx)}
    />}
  </>;
}

function Header() {
  const page = usePageView();
  if (page.kind !== "app" || page.app.id !== "pi.coding.app" || page.focus?.kind !== "workspace") return null;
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
