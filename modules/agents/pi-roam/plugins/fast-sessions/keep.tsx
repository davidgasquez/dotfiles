import { finish, ordered, schedule, type Warm } from "./policy.ts";
import { PI_WORKSPACE, sessionOf, type SessionId } from '@earendil-works/pi-roam/v1';
import type { ConversationKey } from '@earendil-works/pi-roam/v1/harness';
import { AgentConversation, ConversationChoice, SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { createPortal, useHeld, useLocate, useRegistry, useRolePlaces } from '@earendil-works/pi-roam/v1/web';
import { PaneShown } from '@earendil-works/pi-roam/v1/web/layout';
import { useMainConversation } from '@earendil-works/pi-roam/v1/web/sessions';
import { SessionParts, StepsPane, type StepsSpot } from '@earendil-works/pi-roam/v1/web/transcript';
import { Component, memo, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

const nothing = [] as const;
const ignore = () => {};
const all = {};
const empty: readonly SessionId[] = [];

// Only the transcript plugin owns the live ConversationModel used by a visible chat.
// A kept, non-shown Steps part follows that same model without placing a transcript,
// an editor, presence, or a read tracker. The synthetic key selects no actual run.
type Target = {session: SessionId; done: (session: SessionId) => void};
const Background = memo(function Background({ session, conversation, done }: Target & {conversation: ConversationKey}) {
  const parts = useRegistry(SessionParts);
  const part = parts?.find(p => p.slot === 'side' && p.part === StepsPane.part);
  const run = `david.fast-sessions:unselected:${useId()}`;
  const piece = useMemo(() => part?.slot === 'side' ? part.pieceOf({conversation, run} satisfies StepsSpot) : undefined, [conversation, part, run]);
  useHeld(ConversationChoice, {session, conversation}, nothing);
  const feed = useHeld(AgentConversation, {session, conversation}, nothing);
  useEffect(() => {
    if (feed.kind !== 'loading') done(session);
  }, [feed.kind, session, done]);
  if (!piece || part?.slot !== 'side' || !part.keepMounted) return null;
  return <part.component session={session} conversation={conversation} piece={piece} onPiece={ignore} />;
});

const Keep = memo(function Keep({session, done}: Target) {
  const location = useLocate({kind: 'workspace', workspace: session});
  const main = useMainConversation(session);
  useEffect(() => {
    if (location.kind === 'failed' || location.kind === 'unavailable' || main.kind === 'failed' || main.kind === 'unavailable') done(session);
  }, [location.kind, main.kind, done, session]);
  return location.kind === 'ready' && main.kind === 'ready'
    ? <Guard key={main.main}><Background session={session} conversation={main.main} done={done} /></Guard> : null;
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
    const timer = setTimeout(() => done(session), 5000);
    return () => clearTimeout(timer);
  }, [session, done]);
  return null;
}

export function KeepAll() {
  const places = useRolePlaces(PI_WORKSPACE, all);
  const rows = places.kind === 'ready' ? places.rows : undefined;
  const live = useMemo(() => rows?.filter(r => r.kind === SessionWorkspace.name).map(r => sessionOf(r.workspace)).sort().reverse() ?? empty, [rows]);
  const [queue, update] = useState<Warm>({kept: empty, pending: empty});
  const priority = useRef<{live: readonly SessionId[]; order: readonly SessionId[]} | undefined>(undefined);
  const done = useCallback((id: SessionId) => update(q => finish(q, id)), []);
  const [sink] = useState(() => document.createDocumentFragment());
  const limit = Math.min(3, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
  const {retained, next} = useMemo(() => schedule(queue, live, limit), [queue, live, limit]);
  useEffect(() => {
    if (retained !== queue) { update(q => schedule(q, live, limit).retained); return; }
    if (!next) return;
    // Leave room between starts for the foreground. An already-running worker
    // frees its slot quickly; cold workers apply backpressure until ready.
    const timer = setTimeout(() => {
      if (priority.current?.live !== live) priority.current = {live, order: ordered(live, priorities())};
      const candidates = priority.current.order;
      update(q => {
        const {retained: state, next: id} = schedule(q, candidates, limit);
        if (!id) return state;
        return {kept: [...state.kept, id], pending: [...state.pending, id]};
      });
    }, queue.kept.length ? 55 : 120);
    return () => clearTimeout(timer);
  }, [queue, retained, next, live, limit]);
  return createPortal(<PaneShown value={false}>
    {retained.kept.map(session => <Keep key={session} session={session} done={done} />)}
    {retained.pending.map(session => <Deadline key={session} session={session} done={done} />)}
  </PaneShown>, sink);
}

// Keep a future change in the optional side part from taking down the page.
class Guard extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? null : this.props.children; }
}
