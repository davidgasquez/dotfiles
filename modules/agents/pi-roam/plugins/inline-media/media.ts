import { checkValue } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { MentionTypeEntry } from "@earendil-works/pi-roam/v1/web/mentions";

export const maxBytes = 24 * 1024 * 1024;
export type MediaKind = "image" | "audio" | "video";

// Match Pi Files' playable formats. Never treat a URL or an active document as a preview.
export function mediaKind(path: string): MediaKind | undefined {
  if (/[\x00-\x1f]/.test(path) || path.includes("://") || path.startsWith("~")) return;
  if (path.lastIndexOf(".") <= path.lastIndexOf("/") + 1) return;
  if (/\.(png|jpe?g|webp|gif|avif)$/i.test(path)) return "image";
  if (/\.(mp3|m4a|aac|wav|flac|ogg|oga|opus)$/i.test(path)) return "audio";
  if (/\.(mp4|m4v|mov|webm|ogv)$/i.test(path)) return "video";
}

type FileSubject = { machine: MachineId; path: string };
type Mention = { type?: string; subject?: unknown; label: string };
export type Attachment = FileSubject & { label: string; kind: MediaKind; index: number };

export function fileSubject({ type, subject, label }: Mention, file: MentionTypeEntry | undefined) {
  if (!file || type !== file.type.name || label.endsWith("/") || checkValue(file.type.subject, subject) !== undefined) return;
  return subject as FileSubject;
}

export function sentMedia(mentions: readonly Mention[], file: MentionTypeEntry) {
  const items: Attachment[] = [];
  let index = 0;
  for (const mention of mentions) {
    const subject = fileSubject(mention, file);
    if (!subject) continue;
    const kind = mediaKind(subject.path);
    // Only pictures get Files quick-look buttons. Count even those we don't preview (e.g. BMP).
    const look = file.page.look?.shows(subject, mention.label);
    if (kind && (kind !== "image" || look)) items.push({ ...subject, kind, label: mention.label, index });
    if (look) index++;
  }
  return items;
}

export function previewable(blob: Blob) {
  return blob.size <= maxBytes && /^image\/(png|jpeg|webp|gif|avif)$/.test(blob.type);
}

// Match same-name occurrences before filtering. If the composer skipped one, don't guess which chip it was.
export function pendingMedia(files: File[], chips: { id: string; label: string }[]) {
  const uploads = Map.groupBy(chips, chip => chip.label);
  const added = new Map<string, File>();
  for (const [name, group] of Map.groupBy(files, file => file.name)) {
    const matches = uploads.get(name);
    const kind = mediaKind(name);
    if (!kind || !matches || matches.length !== group.length) continue;
    group.forEach((file, i) => {
      if (kind === "image" ? previewable(file) : !file.type || file.type.startsWith(`${kind}/`)) added.set(matches[i]!.id, file);
    });
  }
  return added;
}
