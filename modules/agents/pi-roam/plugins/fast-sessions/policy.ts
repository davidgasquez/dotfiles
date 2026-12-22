import type { SessionId } from '@earendil-works/pi-roam/v1';

// Limits are per page. Releasing a reference starts Pi's ordinary 30s linger.
export const DWELL = 48;
const RECENT_MS = 270_000;
const HOVER_WINDOW = 30_000;
export type Visit = { session: SessionId; until: number };

// Time starts on departure, not arrival. Never keep a second copy of the active session.
export function recent(visits: Visit[], left: SessionId | undefined, active: SessionId | undefined, now: number) {
  const kept = visits.filter(v => v.session !== active && v.session !== left && v.until > now);
  if (left && left !== active) kept.unshift({ session: left, until: now + RECENT_MS });
  return kept.slice(0, 3);
}

// Crossing a long rail shouldn't wake a long list of workers. An intentional click is never rate-limited.
export function hoverBudget() {
  const warmed = new Map<SessionId, number>();
  return (session: SessionId, now: number) => {
    for (const [id, at] of warmed) if (now - at >= HOVER_WINDOW) warmed.delete(id);
    if (warmed.size >= 3 || warmed.has(session)) return false;
    warmed.set(session, now);
    return true;
  };
}

// Existing holds survive a reorder or rename. Stop holding an archived or inaccessible
// session immediately. Start only one new worker per tick, with no limit on the total.
export function plan(kept: readonly SessionId[], live: readonly SessionId[]) {
  const present = new Set(live);
  const retained = kept.filter(id => present.has(id));
  const started = new Set(retained);
  return {
    current: retained.length === kept.length ? kept : retained,
    next: live.find(id => !started.has(id)),
  };
}

// The rail is an ordering hint, never a source of IDs to open. Folded projects
// and sessions outside the current app remain in the tail in creation order.
export function ordered(live: readonly SessionId[], priority: readonly string[]) {
  const ids = new Set(live);
  const result: SessionId[] = [];
  for (const id of priority) if (ids.delete(id as SessionId)) result.push(id as SessionId);
  return result.concat([...ids]);
}

export type Warm = {kept: readonly SessionId[]; pending: readonly SessionId[]};
export function finish(state: Warm, id: SessionId): Warm {
  if (!state.pending.includes(id)) return state;
  return {kept: state.kept, pending: state.pending.filter(p => p !== id)};
}
export function schedule(state: Warm, live: readonly SessionId[], limit: number) {
  const { current, next } = plan(state.kept, live);
  const retained = current === state.kept ? state : {kept: current, pending: state.pending.filter(id => current.includes(id))};
  return {retained, next: retained.pending.length < limit ? next : undefined};
}
