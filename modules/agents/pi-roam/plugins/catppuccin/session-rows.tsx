import { Workspace, type WorkspaceId } from '@earendil-works/pi-roam/v1';
import { ReadAt, SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { createPortal, ErrorLine, type Held, useAction, useHeldEach, useLinks, useMessages, useNarrowViewport, usePageView, useWorkspace } from '@earendil-works/pi-roam/v1/web';
import { markOf, type RowStatus } from '@earendil-works/pi-roam/v1/web/sessions';
import { themeMessages } from "./plugin.ts";
import { watchRegion } from './watch.ts';
import { Fragment, memo, useLayoutEffect, useState } from 'react';

// Native unread marks cover all subsequent answers. Before the first read
// Pi omits the mark, so check the same summary that the visible rail holds.
// Never write read marks: only the transcript knows when an answer was seen.
function firstUnseen(p: RowStatus) {
  const s = p.summary;
  return p.marks[ReadAt.name] === undefined && markOf(p) === 'idle' && s?.run === 'idle' && s.busy === 0 &&
    typeof s.answeredAt === 'number' && s.answeredAt > 0;
}

// Same Move permission and operation as the rail menu. A direct button must
// leave an open thread before it disappears, without adding a history entry.
type ArchiveProps = {
  move: NonNullable<Held<typeof Workspace, readonly ['children']>['can']['move']>;
  parent: WorkspaceId; id: WorkspaceId; name: string; target: HTMLElement;
};

// Four listeners for the entire rail. Enter/leave don't bubble, but the
// capture phase tells us exactly which line changed, even on a child.
const activators = new WeakMap<Element, () => void>();
function bindActivity(rail: HTMLElement) {
  const update = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    if (event instanceof FocusEvent) {
      const item = event.target.closest('[data-coding-item], [data-coding-pinned-item]');
      const line = item?.querySelector('[data-coding-row]')?.parentElement;
      if (line && !(event.relatedTarget instanceof Node && line.contains(event.relatedTarget))) {
        activators.get(line)?.();
      }
    } else {
      activators.get(event.target)?.();
    }
  };
  const events = ['mouseenter', 'mouseleave', 'focusin', 'focusout'];
  for (const name of events) rail.addEventListener(name, update, true);
  return () => { for (const name of events) rail.removeEventListener(name, update, true); };
}

// Only the row in use needs a live navigation subscription and an icon.
// Keep pending calls and any refusal visible when the pointer leaves.
const QuickAction = memo(function QuickAction(props: ArchiveProps) {
  const { target, move } = props;
  const action = useAction(move);
  const [active, setActive] = useState(false);
  useLayoutEffect(() => {
    const link = target.closest('[data-coding-item], [data-coding-pinned-item]')?.querySelector<HTMLElement>('[data-coding-row]');
    const line = link?.parentElement;
    if (!link || !line) return;
    const update = () => setActive(line.matches(':hover, :focus-within'));
    activators.set(line, update);
    update();
    return () => {
      activators.delete(line);
      // Children can update before Pinned. Leave focus in the native row
      // until Coding removes it and chooses the next link.
      const focused = document.activeElement;
      if (focused?.hasAttribute('data-ctp-archive') && line.contains(focused)) link.focus({ preventScroll: true });
    };
  }, [target]);
  return active || action.pending || action.error ? <Archive {...props} action={action} /> : null;
});

function Archive({ move, parent, id, name, target, action }: ArchiveProps & { action: ReturnType<typeof useAction> }) {
  const links = useLinks();
  const { t } = useMessages(themeMessages);
  const page = usePageView();
  const item = target.closest<HTMLElement>('[data-coding-item], [data-coding-pinned-item]');
  const group = target.parentElement?.querySelector('[data-coding-more]')?.parentElement;
  if (!item || !group || page.kind !== 'app' || page.root === id) return null;
  const archive = () => {
    // Keep focus on the button so Coding can hand it to a neighbour on removal.
    if (action.pending) return;
    const link = item.querySelector<HTMLElement>('[data-coding-row]');
    if (!item.isConnected || link?.dataset.codingRow !== id || link.hidden) return;
    void action.run(ctx => {
      // Mirror RailSelection (rail-data.ts): the focus may be a thing
      // in the session, while a start screen can retain a stale path.
      if (page.focus?.workspace === id) {
        links.replace({ kind: 'workspace', workspace: parent });
      }
      return move.archiveWorkspace({ workspace: id, archived: true }, ctx);
    });
  };
  return <>
    {createPortal(<button type="button" data-ctp-archive="" title={t("archive")}
      aria-label={t("archiveSession", name)} aria-disabled={action.pending} onClick={archive}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="m4 12 5 5L20 6" />
      </svg>
    </button>, group)}
    {action.error && createPortal(<ErrorLine text={action.error} />, item)}
  </>;
}

// A session appears once in Coding's rail: either in its level or as a pin.
// Only pins need a lookup to find their parent.
type Slots = Map<WorkspaceId, { target: HTMLElement; parent?: WorkspaceId }>;
function Level({ parent, slots }: { parent: WorkspaceId; slots: Slots }) {
  const narrow = useNarrowViewport();
  const { t } = useMessages(themeMessages);
  const level = useWorkspace(parent, ['children'] as const);
  if (level.kind !== 'ready') return null;
  return level.held.data.children.rows.map(row => {
    const target = slots.get(row.workspace)?.target;
    if (!target || row.kind !== SessionWorkspace.name || row.presence.kind !== 'present') return null;
    return <Fragment key={row.workspace}>
      {firstUnseen(row.presence) && createPortal(<span data-ctp-first-done="" role="img" aria-label={t("unread")}>
        <span />
      </span>, target)}
      {!narrow && level.held.can.move &&
        <QuickAction move={level.held.can.move} parent={parent} id={row.workspace} name={row.name} target={target} />}
    </Fragment>;
  });
}

// A reorder moves existing nodes; keep their subscriptions and hover state.
function sameSlots(a: Slots, b: Slots) {
  if (a.size !== b.size) return false;
  for (const [id, slot] of b) {
    const old = a.get(id);
    if (old?.target !== slot.target || old.parent !== slot.parent) return false;
  }
  return true;
}
function visibleRows(rail: HTMLElement | null) {
  const rows: Slots = new Map();
  for (const slot of rail?.querySelectorAll<HTMLElement>('[data-coding-status]') ?? []) {
    const item = slot.closest<HTMLElement>('[data-coding-item], [data-coding-pinned-item]');
    if (!item) continue;
    const pinned = item.dataset.codingPinnedItem;
    if (pinned) {
      rows.set(pinned as WorkspaceId, { target: slot });
      continue;
    }
    if (item.dataset.codingItemOf !== 'session') continue;
    const parent = item.closest<HTMLElement>('[data-coding-level]')?.dataset.codingLevel as WorkspaceId | undefined;
    const id = item.querySelector<HTMLElement>('[data-coding-row]')?.dataset.codingRow as WorkspaceId | undefined;
    if (id && parent) rows.set(id, { target: slot, parent });
  }
  return rows;
}

export const SessionRows = memo(function SessionRows() {
  const [slots, setRows] = useState(() => visibleRows(null));
  useLayoutEffect(() => {
    const selector = '[data-coding-status]';
    let rail: HTMLElement | null = null;
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if ([...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches(selector) || node.querySelector(selector)))) {
          const next = visibleRows(rail);
          setRows(old => sameSlots(old, next) ? old : next);
          break;
        }
      }
    });
    let unbind: (() => void) | undefined;
    const stop = watchRegion('[data-coding-rail]', node => {
      observer.disconnect();
      unbind?.();
      rail = node;
      unbind = node ? bindActivity(node) : undefined;
      if (node) observer.observe(node, { childList: true, subtree: true });
      setRows(visibleRows(node));
    });
    return () => { observer.disconnect(); unbind?.(); stop(); };
  }, []);
  // Pins can sit outside the open tree. Resolve their parents together and
  // scan each parent's children once, whether folded, open or entirely pinned.
  const parents = new Set<WorkspaceId>();
  const pins: { workspace: WorkspaceId }[] = [];
  for (const [workspace, { parent }] of slots) {
    if (parent) parents.add(parent);
    else pins.push({ workspace });
  }
  const pinned = useHeldEach(Workspace, pins, ['info']);
  for (const own of pinned) {
    const parent = own.kind === 'ready' && own.held.data.info.parent;
    if (parent) parents.add(parent);
  }
  return [...parents].map(parent => <Level key={parent} parent={parent} slots={slots} />);
});
