import { PI_WORKSPACE, reportError, sessionOf, type SessionId } from '@earendil-works/pi-roam/v1';
import type { ConversationKey } from '@earendil-works/pi-roam/v1/harness';
import { AgentConversation, ConversationChoice, SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { createPortal, useHeld, useLocate, useRegistry, useRolePlaces } from '@earendil-works/pi-roam/v1/web';
import { PaneShown } from '@earendil-works/pi-roam/v1/web/layout';
import { useMainConversation } from '@earendil-works/pi-roam/v1/web/sessions';
import { SessionParts, StepsPane, type StepsSpot } from '@earendil-works/pi-roam/v1/web/transcript';
import { Component, memo, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fastSessionsPlugin } from './plugin.ts';
import { finish, ordered, schedule, stableSessions, timing, type Warm } from './policy.ts';

const nothing = [] as const;
const ignore = () => {};
const all = {};
const empty: readonly SessionId[] = [];

// Only the transcript plugin owns the live ConversationModel used by a visible chat.
// Keep its read-only Steps side part offscreen. The synthetic key selects no real run.
type Target = { session: SessionId; done: (session: SessionId) => void };
const Background = memo(function Background({ session, conversation, done }: Target & { conversation: ConversationKey }) {
  const parts = useRegistry(SessionParts);
  const part = parts?.find(p => p.slot === 'side' && p.part === StepsPane.part);
  const run = `${fastSessionsPlugin.name}:unselected:${useId()}`;
  useHeld(ConversationChoice, { session, conversation }, nothing);
  const feed = useHeld(AgentConversation, { session, conversation }, nothing);
  useEffect(() => {
    if (feed.kind !== 'loading') done(session);
  }, [feed.kind, session, done]);
  // Steps follows the model independently. Don't redraw it when our own holds settle.
  return useMemo(() => {
    if (part?.slot !== 'side' || !part.keepMounted) return null;
    const piece = part.pieceOf({ conversation, run } satisfies StepsSpot);
    if (!piece) return null;
    return <Guard><part.component session={session} conversation={conversation} piece={piece} onPiece={ignore} /></Guard>;
  }, [session, conversation, part, run]);
});

const Keep = memo(function Keep({ session, done }: Target) {
  const location = useLocate({ kind: 'workspace', workspace: session });
  const main = useMainConversation(session);
  useEffect(() => {
    if (location.kind === 'failed' || location.kind === 'unavailable' || main.kind === 'failed' || main.kind === 'unavailable') done(session);
  }, [location.kind, main.kind, done, session]);
  if (location.kind !== 'ready' || main.kind !== 'ready') return null;
  return <Background key={main.main} session={session} conversation={main.main} done={done} />;
});

function priorities() {
  const links = document.querySelectorAll<HTMLElement>('[data-coding-rail] [data-coding-row]:not([hidden])');
  const active: string[] = [], pins: string[] = [], rail: string[] = [];
  for (const link of links) {
    const id = link.dataset.codingRow;
    if (!id) continue;
    if (link.getAttribute('aria-current') === 'page') active.push(id);
    else if (link.closest('[data-coding-pinned-item]')) pins.push(id);
    else rail.push(id);
  }
  return [...active, ...pins, ...rail];
}

// Release a scheduling slot, not the actual hold, if a worker stalls. The timer
// belongs to this particular mount so an old callback cannot finish a restore.
function Deadline({session, done}: Target) {
  useEffect(() => {
    const timer = setTimeout(() => done(session), timing.deadline);
    return () => clearTimeout(timer);
  }, [session, done]);
  return null;
}

// Give navigation, scroll and the first paint of the transcript priority over
// starting another worker. A busy page must still make progress on the queue.
function scheduleStart(start: () => void, delay: number) {
  let idle: number | undefined;
  const timer = setTimeout(() => {
    if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(start, {timeout: timing.idleTimeout});
    else start();
  }, delay);
  return () => {
    clearTimeout(timer);
    if (idle !== undefined) cancelIdleCallback(idle);
  };
}

// The active page changes on every switch; only the live set and queue matter here.
export const KeepAll = memo(function KeepAll() {
  const places = useRolePlaces(PI_WORKSPACE, all);
  const rows = places.kind === 'ready' ? places.rows : undefined;
  const last = useRef(empty);
  const live = useMemo(() => rows && stableSessions(last.current,
    rows.filter(r => r.kind === SessionWorkspace.name).map(r => sessionOf(r.workspace))), [rows]);
  useLayoutEffect(() => { if (live) last.current = live; }, [live]);
  const [queue, update] = useState<Warm>({ kept: empty, pending: empty });
  const priority = useRef<{ live: readonly SessionId[]; order: readonly SessionId[] } | undefined>(undefined);
  const done = useCallback((id: SessionId) => update(q => finish(q, id)), []);
  const [sink] = useState(() => document.createDocumentFragment());
  const limit = Math.min(3, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
  const { retained, next } = useMemo(() => schedule(queue, live, limit), [queue, live, limit]);
  const prune = retained !== queue;
  const count = retained.kept.length;
  useEffect(() => {
    if (prune) { update(q => schedule(q, live, limit).retained); return; }
    if (!live || !next) return;
    // Restart on a start (count), not on completions while there's still room.
    return scheduleStart(() => {
      // The rail can still be loading. Warm in ID order and sample again next tick.
      const candidates = priority.current?.live === live ? priority.current.order : ordered(live, priorities());
      if (candidates !== live) priority.current = { live, order: candidates };
      update(q => {
        const { retained: state, next: id } = schedule(q, candidates, limit);
        if (!id) return state;
        return { kept: [...state.kept, id], pending: [...state.pending, id] };
      });
    }, count ? timing.stagger : timing.firstStart);
  }, [prune, count, next, live, limit]);
  return createPortal(<PaneShown value={false}>
    {retained.kept.map(session => <Keep key={session} session={session} done={done} />)}
    {retained.pending.map(session => <Deadline key={session} session={session} done={done} />)}
  </PaneShown>, sink);
});

// Keep a future change in the optional side part from taking down the page.
class Guard extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(error: unknown) {
    reportError(`${fastSessionsPlugin.name}: failed to warm the Steps pane`, error);
  }
  override render() { return this.state.failed ? null : this.props.children; }
}
