import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { defineFacet, type SessionId, sessionOf, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { AgentConversation, type SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  command, pageHold, plugin, RowSheet, useAction, useHeld, useMessages, usePageSlot, usePageView, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { menuAction, RailButtons } from "./rail.tsx";
import { CommitIcon } from "./commit-icon.tsx";
import { autoCommit, messages } from "./plugin.ts";
import { commit, commitSlot, registerSlash } from "./slash.tsx";
import "./styles.css";

const NO_READ = [] as const;
const ACTIVITY = ["activity"] as const;
const pending = plugin(autoCommit.name).pageSlot<{ answeredAt: number; until: number } | undefined>("pending", { initial: undefined });

// Only the main agent can spawn a subagent. Send a normal, visible request without touching the draft.
const request = `Auto-commit: spawn one Pi subagent with forked context to review, commit and push changes in this session’s repository. Pass it these rules. Do not commit or push yourself, even if subagents are unavailable.
Follow repository instructions and hooks. Review status and diffs. If anything is staged, commit only the reviewed index as-is. Otherwise stage only specific reviewed changes from this session. Leave unrelated work untouched. Recheck the staged diff before committing. Stop on conflicts, concurrent edits, secrets, unrelated staged work, unclear scope or nothing to commit. Make one new commit. Never amend or discard changes.
Only after a successful commit, push that exact commit to the current branch’s configured remote upstream. Verify the branch and HEAD are unchanged since committing and the remote tip is the new commit’s parent. Use an explicit remote and single refspec. Never force-push, push tags or other commits, or change tracking. If verification fails, the upstream is missing or the push fails, leave the commit local and explain why.
Wait for the subagent and report the commit hash and subject, push destination and outcome, or why it stopped.`;

type Job = { session: SessionId; id: string; conversation?: string };

function SessionCommit({ session, job, finish }: {
  session: SessionId; job: Job | undefined; finish: (job: Job) => void;
}) {
  const { t } = useMessages(messages);
  const where = useConversationLocation(session, undefined);
  const activity = useWorkspace(session, ACTIVITY);
  const target = where.kind === "ready" && where.chosen ? { session, conversation: where.key } : undefined;
  const feed = useHeld(AgentConversation, target, NO_READ);
  const sender = feed.kind === "ready" ? feed.held.can.send : undefined;
  const facts = activity.kind === "ready" ? activity.held.data.activity : null;
  const summary = facts?.summary as SessionSummary | null;
  // A failed main can have working subagents. Bridge submit -> first report,
  // even when a short run's first report is already its final answer.
  const [submitted, setSubmitted] = usePageSlot(pending, session);
  const working = !facts || facts.attention === "working" || (summary?.busy ?? 0) > 0;
  const answeredAt = summary?.answeredAt ?? 0;
  const waiting = submitted?.answeredAt === answeredAt && submitted.until > Date.now();
  useLayoutEffect(() => {
    if (!submitted || !facts) return;
    if (!waiting || working) { setSubmitted(undefined); return; }
    const timer = setTimeout(() => setSubmitted(undefined), submitted.until - Date.now());
    return () => clearTimeout(timer);
  }, [submitted, setSubmitted, facts, working, waiting]);
  const busy = working || waiting;
  const [, setMode] = usePageSlot(commitSlot, target ? `${session}:${target.conversation}` : "");
  const mode = !sender || !target ? "off" : busy || job ? "busy" : "ready";
  useLayoutEffect(() => {
    if (!target) return;
    setMode(mode);
    return () => setMode("off");
  }, [mode, target?.conversation, setMode]);

  // Only an explicit click or command creates a job. Claim it once, even if
  // the conversation or activity updates while the submit is in flight.
  const started = useRef<string>(undefined);
  const [failure, setFailure] = useState<string>();
  const { run } = useAction(feed.kind === "ready" ? feed.held : undefined);
  const loading = where.kind === "loading" || activity.kind === "loading" || (target && feed.kind === "loading");
  useEffect(() => {
    if (!job || started.current === job.id || loading) return;
    started.current = job.id;
    if (!sender || !target || !facts || (job.conversation && job.conversation !== target.conversation)) {
      setFailure(t("unavailable"));
      return;
    }
    if (busy) {
      setFailure(t("busy"));
      return;
    }
    void run(ctx => sender.submit({
      parts: [request], to: "agent", whenBusy: "followUp", requestId: job.id,
    }, ctx)).then(result => {
      if (result.kind === "failed") {
        setFailure(result.error);
        return;
      }
      setSubmitted({ answeredAt, until: Date.now() + 15_000 });
      finish(job);
    });
  }, [job, loading, sender, target, facts, busy, t, run, setSubmitted, answeredAt, finish]);

  if (!job || !failure) return null;
  return <RowSheet Icon={CommitIcon} title={t("menuLabel")} line={null} note={failure}
    onClose={() => { setFailure(undefined); finish(job); }}>{() => null}</RowSheet>;
}

function currentSession(page: ReturnType<typeof usePageView>) {
  if (page.kind !== "app" || page.app.id !== "pi.coding.app" || page.target?.kind !== "workspace") return null;
  // An exact link at the app's own root names a session but has no focus.
  if (!page.focus && !(page.piece[0] === "~c" && page.piece[2] === "~entry")) return null;
  if (![undefined, "~side", "~thing", "~c"].includes(page.piece[0])) return null;
  const leaf = page.path.at(-1);
  if (leaf?.kind !== SessionWorkspace.name) return null;
  return sessionOf(leaf.workspace);
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  command(self, commit);

  // Scope requests to this page, not a persistent slot that could replay a send.
  let enqueue: ((job: Job) => void) | undefined;
  const choose = (session: SessionId, conversation?: string) => enqueue?.({ session, conversation, id: uuidv7() });
  registerSlash(self, choose);
  self.contribute(CodingRailActions, [menuAction(choose)]);
  self.contribute(CodingRailSections, [
    { slot: "header", part: autoCommit.id("rail"), order: 40, component: () => <RailButtons choose={choose} /> },
  ]);

  // Keep the active composer's commands live and hold other sessions only
  // while submitting. Repeated clicks can't enqueue a second concurrent send.
  pageHold(self, function CommitRequests() {
    const active = currentSession(usePageView());
    const [jobs, setJobs] = useState<Job[]>([]);
    useLayoutEffect(() => {
      enqueue = job => setJobs(before => before.some(j => j.session === job.session) ? before : [...before, job]);
      return () => { enqueue = undefined; };
    }, []);
    const finish = (job: Job) => setJobs(before => before.filter(j => j !== job));
    const sessions = new Set(jobs.map(job => job.session));
    if (active) sessions.add(active);
    return <>{[...sessions].map(session =>
      <SessionCommit key={session} session={session} job={jobs.find(j => j.session === session)} finish={finish} />
    )}</>;
  });
});
