import { isFullPath, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ChatEntry, type ChatData } from "@earendil-works/pi-roam/v1/sessions";
import { type Access, createPortal, type EntryRecord, type PlainAccess, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { memo, useEffect, useEffectEvent, useState } from "react";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { useImageURL } from "./image-url.ts";
import { raster } from "./plugin.ts";
import styles from "./preview.module.css";

type Reader = Access<typeof AgentConversation, "read">;
type Target = { bubble: HTMLElement; id: EntryRecord["id"] };
const pictureChip = 'button[data-mention-open="pi.files.file"][data-mention-look]';
const own = '[data-transcript-user="own"]';

// There is no user-bubble slot. Bind only to committed entries of this composer's transcript.
// Track the nodes, not their displayed filenames: several attachments can be named image.png.
function useTargets(root: HTMLElement, conversation: ConversationKey) {
  const [targets, setTargets] = useState<Target[]>([]);
  useEffect(() => {
    const scan = () => {
      const next: Target[] = [];
      // Most sessions have no picture chips. Query once, not once per message.
      let previous: Element | null = null;
      for (const chip of root.querySelectorAll(pictureChip)) {
        const article = chip.closest(own);
        if (!article || article === previous || article.closest('[data-transcript]')?.getAttribute('data-transcript') !== conversation) continue;
        previous = article;
        const bubble = article.firstElementChild;
        if (!(bubble instanceof HTMLElement) || !bubble.contains(chip) || bubble.querySelector('[data-transcript-images]')) continue;
        const key = article.closest('[data-row-key]')?.getAttribute('data-row-key');
        if (!key || !/^e:[1-9]\d*$/.test(key)) continue;
        const id = Number(key.slice(2));
        if (Number.isSafeInteger(id)) next.push({ bubble, id: id as EntryRecord["id"] });
      }
      setTargets(old => old.length === next.length && old.every((t, i) => t.bubble === next[i]?.bubble && t.id === next[i]?.id) ? old : next);
    };
    const relevant = `${pictureChip}, [data-transcript-images]`;
    const changed = (nodes: NodeList) => Array.from(nodes).some(node => node instanceof Element &&
      (node.matches(relevant) || node.querySelector(relevant)));
    const observer = new MutationObserver(records => {
      for (const r of records) {
        if (r.target instanceof Element && r.target.closest('[data-main-foot], [data-transcript-answer], [data-inline-sent-images]')) continue;
        if (changed(r.addedNodes) || changed(r.removedNodes)) { scan(); break; }
      }
    });
    observer.observe(root, { subtree: true, childList: true });
    scan();
    return () => observer.disconnect();
  }, [root, conversation]);
  return targets;
}

// AgentConversation.entries empties expansion blocks. File subjects survive, including
// the upload's unique path and original machine. Never infer a path from a displayed label.
type Photo = { machine: MachineId; path: string; label: string; index: number };
function pictures(entry: EntryRecord) {
  const mentions = entry.kind === ChatEntry.kind ? (entry.data as unknown as ChatData).mentions : inputMentions(entry);
  const images: Photo[] = [];
  let index = 0;
  for (const mention of mentions) {
    if (mention.type !== 'pi.files.file' || !mention.subject || typeof mention.subject !== 'object') continue;
    const { path, machine } = mention.subject as Record<string, unknown>;
    if (typeof path !== 'string' || !isFullPath(path) || mention.label.endsWith('/') || !/\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(path)) continue;
    if (raster(path) && typeof machine === 'string' && /^[^/\\?#%\s]{1,200}$/.test(machine) && machine !== '.' && machine !== '..')
      images.push({ machine: machine as MachineId, path, label: mention.label, index });
    index++;
  }
  return images;
}

function LoadedPhoto({ files, photo, bubble }: { files: PlainAccess<typeof Files>; photo: Photo; bubble: HTMLElement }) {
  const [src, failed] = useImageURL(files, photo.path);
  if (!src) return null;
  return <button type="button" title={photo.label} aria-label={`Preview ${photo.label}`}
    onClick={e => { e.stopPropagation(); bubble.querySelectorAll<HTMLButtonElement>(pictureChip)[photo.index]?.click(); }}>
    <img src={src} alt={photo.label} decoding="async" onError={failed} />
  </button>;
}

function SentPhoto({ session, photo, bubble }: { session: SessionId; photo: Photo; bubble: HTMLElement }) {
  const hold = useHeld(Files, { workspace: session, machine: photo.machine }, [] as const);
  return hold.kind === 'ready' ? <LoadedPhoto files={hold.held.plain} photo={photo} bubble={bubble} /> : null;
}

// Only immutable committed ids, scoped to this reader and its conversation.
// Cache file subjects, never the entry, its text, display permissions or a download ticket.
const manifests = new WeakMap<Reader, Map<number, Photo[]>>();
function SentGallery({ reader, bubble, id, session }: Target & { reader: Reader; session: SessionId }) {
  const run = useEffectEvent(useAction().overlap);
  const [photos, setPhotos] = useState<Photo[]>([]);
  useEffect(() => {
    const cancel = new AbortController();
    const load = async () => {
      const cached = manifests.get(reader)?.get(id);
      if (cached) { setPhotos(cached); return; }
      const result = await run(async context => {
        const page = await reader.entries({ minEntry: id, maxEntry: id, limit: 1 }, withAbortSignal(cancel.signal, context));
        const entry = page.items[0] as EntryRecord | undefined;
        return entry?.id === id ? pictures(entry) : undefined;
      });
      if (cancel.signal.aborted || result.kind !== 'done' || !result.value) return;
      const map = manifests.get(reader) ?? new Map<number, Photo[]>();
      map.set(id, result.value);
      if (map.size > 64) map.delete(map.keys().next().value!);
      manifests.set(reader, map);
      setPhotos(result.value);
    };
    const observer = new IntersectionObserver(records => {
      if (records.some(r => r.isIntersecting)) { observer.disconnect(); void load(); }
    }, { root: bubble.closest('[data-transcript-scroller]'), rootMargin: '96px 0px' });
    observer.observe(bubble);
    return () => { observer.disconnect(); cancel.abort(); };
  }, [reader, id, bubble]);
  if (!photos.length) return null;
  return <div className={styles.sent} data-inline-sent-images="">
    {photos.map(photo => <SentPhoto key={photo.index} session={session} photo={photo} bubble={bubble} />)}
  </div>;
}

export const SentImages = memo(function SentImages({ root, session, conversation }: { root: HTMLElement; session: SessionId; conversation: ConversationKey }) {
  const targets = useTargets(root, conversation);
  return targets.length ? <Galleries targets={targets} session={session} conversation={conversation} /> : null;
});

function Galleries({targets, session, conversation}: {targets: Target[]; session: SessionId; conversation: ConversationKey}) {
  const hold = useHeld(AgentConversation, { session, conversation }, [] as const);
  const reader = hold.kind === 'ready' ? hold.held.can.read : undefined;
  if (!reader) return null;
  return <>{targets.map(({ bubble, id }) => createPortal(
    <SentGallery session={session} reader={reader} bubble={bubble} id={id} />, bubble, `${session}/${conversation}/${id}`
  ))}</>;
}
