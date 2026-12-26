import { arr, obj, type Static, str, WorkspaceId } from "@earendil-works/pi-roam/v1";

// Only the index belongs to us. Text, chips, pending files and undo history stay
// with the transcript's composer. Changing Where must never change its key.
const Entry = obj({ id: str(), where: WorkspaceId });
export const Index = arr(Entry);
export type Draft = Static<typeof Entry>;

export function draftKey(draft: Draft) {
  return `start/${draft.id}`;
}

// A fresh New (even for the same project) gets its own screen. Back and reload
// keep that ID. A rail link can only select a draft already in this user's index.
export function selectDraft(rows: readonly Draft[], place: WorkspaceId, screen: string, requested: string | null, legacy = false) {
  const saved = rows.find(row => row.id === requested) ?? rows.find(row => row.id === screen);
  if (saved) return { draft: saved, fresh: false };
  // Adopt an existing pre-plugin message, but never share an empty key across tabs.
  const id = legacy && !rows.some(row => row.id === place) ? place : screen;
  return { draft: { id, where: place }, fresh: true };
}

export type Segment = string | { kind: string; label: string; text?: string };

export function hasContent(value: readonly Segment[]) {
  return value.some(segment => typeof segment !== "string" || /\S/.test(segment));
}

// Don't render a whole long paste in the rail, even in the link's title.
export function preview(value: readonly Segment[]) {
  let line = "";
  for (const segment of value) {
    const text = typeof segment === "string" ? segment :
      segment.kind === "mention" ? `@${segment.label}` : segment.text ?? segment.label;
    const words = text.trimStart();
    if (words !== text && line) line += " ";
    line += words.slice(0, 120);
    if (line.length >= 120) break;
  }
  return line.trim().replace(/\s+/g, " ").slice(0, 120).replace(/[\uD800-\uDBFF]$/, "");
}
