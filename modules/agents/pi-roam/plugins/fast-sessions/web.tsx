import { defineFacet, sessionOf, type SessionId, type WorkspaceId, Workspace } from '@earendil-works/pi-roam/v1';
import { CodingApp } from '@earendil-works/pi-roam/v1/coding';
import { AgentConversation, ConversationChoice, SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { SessionView } from '@earendil-works/pi-roam/v1/transcript';
import { pageHold, preHoldLocate, useHeld, useLocate, useMe, usePageView, usePreHold, useRegistry, useWorkspace } from '@earendil-works/pi-roam/v1/web';
import { CodingRailRows } from '@earendil-works/pi-roam/v1/web/coding';
import { type PageShown, useDrawnPage } from '@earendil-works/pi-roam/v1/web/kit';
import { useMainConversation } from '@earendil-works/pi-roam/v1/web/sessions';
import { preHoldSessionComposer } from '@earendil-works/pi-roam/v1/web/transcript';
import { memo, useEffect, useRef, useState } from 'react';
import { KeepAll } from './keep.tsx';
import { hoverBudget, recent, timing, type Visit } from './policy.ts';

const NONE = [] as const;
// Contract copies share the synced wire object, NOT the transcript plugin's private model.
// No extra view watch, hidden frames, presence, read marks or drafts.
const Retain = memo(function Retain({ session }: { session: SessionId }) {
  const place = useLocate({ kind: 'workspace', workspace: session });
  return place.kind === 'ready' ? <References session={session} /> : null;
});
function References({ session }: { session: SessionId }) {
  const main = useMainConversation(session);
  const target = main.kind === 'ready' ? { session, conversation: main.main } : undefined;
  useHeld(AgentConversation, target, NONE);
  useHeld(ConversationChoice, target, NONE);
  return null;
}

type Target = { session: SessionId; parent?: WorkspaceId };
// Coding's own prehold has the right contract instances and can start the worker from
// the existing rail summary, without first waiting for the session's workspace.
function Ahead({ session, parent }: Target) {
  const pre = usePreHold();
  const prehold = useRegistry(CodingRailRows)?.get(SessionWorkspace.name)?.prehold;
  const level = useWorkspace(parent, ['children'] as const);
  const child = level.kind === 'ready' ? level.held.data.children.rows.find(row => row.workspace === session) : undefined;
  const native = !!(parent && prehold && child?.kind === SessionWorkspace.name && child.presence.kind === 'present');
  const requested = useRef(false);
  useEffect(() => {
    if (!native || requested.current || document.hidden || !parent || !prehold || child?.presence.kind !== 'present') return;
    requested.current = true;
    prehold({ kind: 'workspace', workspace: session, workspaceKind: child.kind, name: child.name,
      path: [parent, session], presence: child.presence, access: child.presence.access }, pre);
  }, [native, session, child, parent, prehold, pre]);
  return native ? null : <Direct session={session} />;
}

// Pinned sessions can be outside the open tree. Resolve their actual main key.
function Direct({ session }: { session: SessionId }) {
  const main = useMainConversation(session);
  const pre = usePreHold();
  const conversation = main.kind === 'ready' ? main.main : undefined;
  useEffect(() => {
    if (conversation === undefined || document.hidden) return;
    pre(AgentConversation, { session, conversation }, NONE);
    preHoldSessionComposer(pre, session, conversation);
  }, [session, conversation, pre]);
  return null;
}

const linkSelector = '[data-coding-rail] :is([data-coding-item-of="session"], [data-coding-pinned-item]) a[data-coding-row][href]';
function row(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLAnchorElement>(linkSelector) : null;
}
function candidate(link: HTMLAnchorElement) {
  const id = link.dataset.codingRow;
  if (!id || link.hidden || !link.isConnected || link.getAttribute('aria-current') === 'page') return;
  return sessionOf(id as WorkspaceId);
}

const Intent = memo(function Intent() {
  const pre = usePreHold();
  const [ahead, setAhead] = useState<Target>();
  useEffect(() => {
    const allow = hoverBudget();
    let delay: ReturnType<typeof setTimeout> | undefined;
    let release: ReturnType<typeof setTimeout> | undefined;
    function warm(session: SessionId, link: HTMLAnchorElement) {
      preHoldLocate(pre, { kind: 'workspace', workspace: session });
      pre(Workspace, { workspace: session }, ['activity', 'info'] as const);
      const parent = link.closest<HTMLElement>('[data-coding-level]')?.dataset.codingLevel as WorkspaceId | undefined;
      setAhead({session, parent});
      clearTimeout(release);
      release = setTimeout(() => setAhead(undefined), timing.ahead);
    }
    function enter(e: PointerEvent | FocusEvent) {
      const link = row(e.target);
      if (link && e.relatedTarget instanceof Node && link.contains(e.relatedTarget)) return;
      clearTimeout(delay);
      if (!link || ('pointerType' in e && (e.pointerType !== 'mouse' || e.buttons !== 0))) return;
      const id = candidate(link);
      if (!id || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
      delay = setTimeout(() => {
        if (!document.hidden && candidate(link) === id && link.matches(':hover, :focus-within') && allow(id, performance.now())) warm(id, link);
      }, 'pointerType' in e ? timing.hover : timing.focus);
    }
    function leave(e: PointerEvent | FocusEvent) {
      const link = row(e.target);
      if (link && !(e.relatedTarget instanceof Node && link.contains(e.relatedTarget))) clearTimeout(delay);
    }
    function press() { clearTimeout(delay); }
    function click(e: MouseEvent) {
      press();
      // Session Keys activates the existing anchor via .click(), without a pointerdown.
      if (e.detail !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || document.hidden) return;
      const link = row(e.target);
      const id = link && candidate(link);
      if (id) warm(id, link);
    }
    document.addEventListener('pointerover', enter, true);
    document.addEventListener('pointerout', leave, true);
    document.addEventListener('focusin', enter, true);
    document.addEventListener('focusout', leave, true);
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('click', click, true);
    return () => {
      clearTimeout(delay); clearTimeout(release);
      document.removeEventListener('pointerover', enter, true);
      document.removeEventListener('pointerout', leave, true);
      document.removeEventListener('focusin', enter, true);
      document.removeEventListener('focusout', leave, true);
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('click', click, true);
    };
  }, [pre]);
  return ahead ? <Ahead key={ahead.session} {...ahead} /> : null;
});

function History({ active }: { active?: SessionId }) {
  const last = useRef<SessionId | undefined>(undefined);
  const [visits, setVisits] = useState<Visit[]>([]);
  useEffect(() => {
    const left = last.current;
    last.current = active;
    if (left === active) return;
    const now = performance.now();
    setVisits(old => recent(old, left, active, now));
  }, [active]);
  useEffect(() => {
    const end = visits.at(-1)?.until;
    if (!end) return;
    const timer = setTimeout(() => {
      const now = performance.now();
      setVisits(old => recent(old, undefined, active, now));
    }, Math.max(1, Math.ceil(end - performance.now())));
    return () => clearTimeout(timer);
  }, [visits, active]);
  return <>{visits.map(v => <Retain key={v.session} session={v.session} />)}</>;
}

function activeSession(page: PageShown) {
  // A standalone session view also holds its feed. A thing's page or Settings can
  // have exactly the same path, but doesn't show the session's transcript.
  if (page.kind === 'target' && page.face.kind === 'view' && page.face.view === SessionView && page.target.kind === 'workspace') {
    return sessionOf(page.target.workspace);
  }
  if (page.kind !== 'app' || page.app.id !== CodingApp) return;
  const leaf = page.path.at(-1);
  if (leaf?.kind !== SessionWorkspace.name) return;
  const route = page.app.route?.parse(page.piece)?.value;
  const kind = route && typeof route === 'object' && 'kind' in route ? route.kind : undefined;
  if (kind === 'settings' || kind === 'inbox' || kind === 'start') return;
  // Coding also shows a message at its app root, where there is no focus.
  if (page.focus?.kind === 'workspace' || (page.focus === null && leaf.workspace === page.root && kind === 'message')) {
    return sessionOf(leaf.workspace);
  }
}

function FastSessions() {
  const me = useMe();
  const page = useDrawnPage(usePageView());
  const owner = me?.kind === 'person' && me.owner;
  const coding = page.kind === 'app' && page.app.id === CodingApp;
  // Stay mounted across navigation, including Settings. Other people's browsers
  // retain the previous lightweight behavior, not an always-on set of workers.
  return <>
    {owner && <KeepAll />}
    {coding && <Intent />}
    {me?.kind === 'person' && !owner && <History key={me.person} active={activeSession(page)} />}
  </>;
}
export default defineFacet((_host, self) => pageHold(self, FastSessions));
