import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Recommendation, Suggestion } from "./inbox-types.ts";

type Inbox = readonly Recommendation[];
type Status = Recommendation["status"];

/** Snoozes expire on read, without a timer or a write while the dashboard is closed. */
export function suggestions(items: Inbox, now: number): Recommendation[] {
  return items.map((item) =>
    item.status === "snoozed" && item.snoozedUntil <= now
      ? { ...item, status: "suggested", updated: item.snoozedUntil, snoozedUntil: 0 }
      : item,
  );
}

// A prior boot is not evidence that a problem has been fixed. Keep these notes
// inspectable, but don't count them as current local observations after restart.
export function group(item: Recommendation, bootMs: number) {
  if (closed(item)) return "Closed";
  if (item.status === "snoozed") return "Snoozed";
  if (
    item.status === "suggested" &&
    (item.target ?? "helix") === "helix" &&
    (item.action === "health" || item.action === "performance") &&
    item.updated < bootMs
  )
    return "Earlier";
  return "Open";
}

function clean(value: string): string {
  const text = value.trim().replace(/\s+/gu, " ");
  if (!text) throw new Error("Recommendations require a title, evidence and benefit.");
  return text;
}

function key(title: string): string {
  return title.normalize("NFKC").toLowerCase();
}

function closed(item: Recommendation): boolean {
  return item.status === "dismissed" || item.status === "resolved";
}

// Keep the inbox bounded, but never evict a pending decision to accommodate a new suggestion.
function makeRoom(items: Inbox, session: SessionId): Inbox {
  if (items.filter((item) => item.session === session && !closed(item)).length >= 20) {
    throw new Error("This session already has 20 open recommendations.");
  }
  if (items.length < 100) return items;
  const oldest = items.filter(closed).sort((a, b) => a.updated - b.updated)[0];
  if (!oldest) throw new Error("The inbox is full. Resolve or dismiss a recommendation first.");
  return items.filter((item) => item !== oldest);
}

/** Title is the stable key within a session. The returned first item is the result of the upsert. */
export function suggest(
  items: Inbox,
  input: Suggestion,
  session: SessionId,
  now: number,
  newId: string,
): Recommendation[] {
  const fields: Suggestion = {
    title: clean(input.title),
    evidence: clean(input.evidence),
    benefit: clean(input.benefit),
    action: input.action,
    risk: input.risk,
    priority: input.priority,
  };
  const current = suggestions(items, now);
  const title = key(fields.title);
  const previous = current.find((item) => item.session === session && key(item.title) === title);
  if (previous) {
    // Never silently change what a person accepted or resurrect a dismissed finding.
    if (previous.status !== "suggested" && previous.status !== "snoozed") {
      throw new Error(`This recommendation is ${previous.status}. Only the owner can reopen it.`);
    }
    return [{ ...previous, ...fields, updated: now }, ...current.filter((item) => item !== previous)];
  }
  return [
    { ...fields, id: newId, session, created: now, updated: now, status: "suggested", snoozedUntil: 0 },
    ...makeRoom(current, session),
  ];
}

/** Owner controls and server-managed run state. Agents must use resolve instead. */
export function transition(items: Inbox, id: string, status: Status, now: number, snoozedUntil = 0): Recommendation[] {
  const current = suggestions(items, now);
  const item = current.find((entry) => entry.id === id);
  if (!item) throw new Error("Recommendation not found.");
  if (status === "snoozed" && (!Number.isSafeInteger(snoozedUntil) || snoozedUntil <= now)) {
    throw new Error("Snooze until a future time.");
  }
  const until = status === "snoozed" ? snoozedUntil : 0;
  if (status !== "suggested" && item.status === status && item.snoozedUntil === until) return current;
  return current.map((entry) => (entry === item ? { ...item, status, updated: now, snoozedUntil: until } : entry));
}

export function resolve(items: Inbox, id: string, session: SessionId, now: number): Recommendation[] {
  const item = items.find((entry) => entry.id === id && entry.session === session);
  if (!item) throw new Error("Recommendation not found in this session.");
  if (item.status === "dismissed") throw new Error("This recommendation was dismissed.");
  return transition(items, id, "resolved", now);
}
