import type { ChildRow, Workspace, WorkspaceId } from '@earendil-works/pi-roam/v1';
import { ArchiveIcon, createPortal, ErrorLine, type Held, useAction, useLinks, useNarrowViewport, usePageView, useWorkspace } from '@earendil-works/pi-roam/v1/web';
import { watchRegion } from './watch.ts';
import { Fragment, memo, useLayoutEffect, useState } from 'react';

// Native unread marks cover all subsequent answers. Before the first read
// Pi omits the mark, so check the same summary that the visible rail holds.
// Never write read marks: only the transcript knows when an answer was seen.
function firstUnseen(row: ChildRow) {
  const p = row.presence;
  if (row.kind !== 'pi.sessions.session' || p.kind !== 'present') return false;
  const s = p.summary;
  return p.marks['pi.sessions.read-at'] === undefined && p.attention !== 'working' &&
    p.attention !== 'failed' && s?.run === 'idle' && s.busy === 0 &&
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
    const line = target.closest('[data-coding-item], [data-coding-pinned-item]')?.querySelector('[data-coding-row]')?.parentElement;
    if (!line) return;
    const update = () => setActive(line.matches(':hover, :focus-within'));
    activators.set(line, update);
    update();
    return () => { activators.delete(line); };
  }, [target]);
  return active || action.pending || action.error ? <Archive {...props} action={action} /> : null;
});

function Archive({ move, parent, id, name, target, action }: ArchiveProps & { action: ReturnType<typeof useAction> }) {
  const links = useLinks();
  const page = usePageView();
  const item = target.closest<HTMLElement>('[data-coding-item], [data-coding-pinned-item]');
  const group = target.parentElement?.querySelector('[data-coding-more]')?.parentElement;
  if (!move || !item || !group || page.kind !== 'app' || page.root === id) return null;
  const archive = () => {
    const link = item.querySelector<HTMLElement>('[data-coding-row]');
    if (!item.isConnected || link?.dataset.codingRow !== id || link.hidden) return;
    void action.run(ctx => {
      if (page.path.at(-1)?.workspace === id) {
        links.replace({ kind: 'workspace', workspace: parent });
      }
      return move.archiveWorkspace({ workspace: id, archived: true }, ctx);
    });
  };
  return <>
    {createPortal(<button type="button" data-ctp-archive="" title="Archive"
      aria-label={`Archive ${name}`} disabled={action.pending} onClick={archive}>
      <ArchiveIcon />
    </button>, group)}
    {action.error && createPortal(<ErrorLine text={action.error} />, item)}
  </>;
}

type Slots = Map<WorkspaceId, HTMLElement>;
function Level({ parent, slots }: { parent: WorkspaceId; slots: Slots }) {
  const narrow = useNarrowViewport();
  const level = useWorkspace(parent, ['children'] as const);
  if (level.kind !== 'ready') return null;
  return level.held.data.children.rows.map(row => {
    const target = slots.get(row.workspace);
    if (!target || row.kind !== 'pi.sessions.session' || row.presence.kind !== 'present') return null;
    return <Fragment key={row.workspace}>
      {firstUnseen(row) && createPortal(<span data-ctp-first-done="" role="img" aria-label="Done, unread">
        <span />
      </span>, target)}
      {!narrow && level.held.can.move &&
        <QuickAction move={level.held.can.move} parent={parent} id={row.workspace} name={row.name} target={target} />}
    </Fragment>;
  });
}

// A pin can be outside the open project tree.
function Pin({ id, slot }: { id: WorkspaceId; slot: HTMLElement }) {
  const own = useWorkspace(id, ['info'] as const);
  const parent = own.kind === 'ready' && own.held.data.info.parent;
  return parent ? <Level parent={parent} slots={new Map([[id, slot]])} /> : null;
}

// A reorder moves existing nodes; keep their subscriptions and hover state.
function sameSlots(a: Slots | undefined, b: Slots) {
  if (!a || a.size !== b.size) return false;
  for (const [id, node] of b) if (a.get(id) !== node) return false;
  return true;
}
function visibleRows(rail: HTMLElement | null) {
  const levels = new Map<WorkspaceId, Slots>();
  const pins: Slots = new Map();
  for (const slot of rail?.querySelectorAll<HTMLElement>('[data-coding-status]') ?? []) {
    const item = slot.closest<HTMLElement>('[data-coding-item], [data-coding-pinned-item]');
    if (!item) continue;
    const pinned = item.dataset.codingPinnedItem;
    if (pinned) {
      pins.set(pinned as WorkspaceId, slot);
      continue;
    }
    if (item.dataset.codingItemOf !== 'session') continue;
    const parent = item.closest<HTMLElement>('[data-coding-level]')?.dataset.codingLevel as WorkspaceId | undefined;
    const id = item.querySelector<HTMLElement>('[data-coding-row]')?.dataset.codingRow as WorkspaceId | undefined;
    if (!id || !parent) continue;
    let slots = levels.get(parent);
    if (!slots) {
      slots = new Map();
      levels.set(parent, slots);
    }
    slots.set(id, slot);
  }
  return { levels, pins };
}

export const SessionRows = memo(function SessionRows() {
  const [{ levels, pins }, setRows] = useState(() => visibleRows(null));
  useLayoutEffect(() => {
    const selector = '[data-coding-status]';
    let rail: HTMLElement | null = null;
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if ([...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches(selector) || node.querySelector(selector)))) {
          const next = visibleRows(rail);
          setRows(old => old.levels.size === next.levels.size && sameSlots(old.pins, next.pins) &&
            [...next.levels].every(([id, slots]) => sameSlots(old.levels.get(id), slots)) ? old : next);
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
  return <>
    {[...levels].map(([parent, slots]) => <Level key={parent} parent={parent} slots={slots} />)}
    {[...pins].map(([id, slot]) => <Pin key={id} id={id} slot={slot} />)}
  </>;
});
