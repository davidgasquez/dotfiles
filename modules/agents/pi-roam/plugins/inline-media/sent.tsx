import { type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ChatEntry, type ChatData } from "@earendil-works/pi-roam/v1/sessions";
import { type Access, createPortal, type EntryRecord, type PlainAccess, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { memo, useEffect, useEffectEvent, useState } from "react";
import type { MentionTypeEntry } from "@earendil-works/pi-roam/v1/web/mentions";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { useImageURL } from "./image-url.ts";
import { type Attachment, sentMedia } from "./media.ts";
import { Stream } from "./player.tsx";
import styles from "./preview.module.css";

type Reader = Access<typeof AgentConversation, "read">;
type Target = { bubble: HTMLElement; nativeImages: boolean; id: EntryRecord["id"] };
const fileChip = '[data-mention-open="pi.files.file"]';
const pictureChip = 'button[data-mention-open="pi.files.file"][data-mention-look]';
const own = '[data-transcript-user="own"]';

// There is no user-bubble slot. Bind only to committed entries of this composer's transcript.
// Track the nodes, not their displayed filenames: several attachments can be named image.png.
function useTargets(root: HTMLElement, conversation: ConversationKey) {
  const [targets, setTargets] = useState<Target[]>([]);
  useEffect(() => {
    const scan = () => {
      const next: Target[] = [];
      // Most sessions have no file chips. Query once, not once per message.
      let previous: Element | null = null;
      for (const chip of root.querySelectorAll(fileChip)) {
        const article = chip.closest(own);
        if (!article || article === previous || article.closest('[data-transcript]')?.getAttribute('data-transcript') !== conversation) continue;
        previous = article;
        const bubble = article.firstElementChild;
        if (!(bubble instanceof HTMLElement) || !bubble.contains(chip)) continue;
        const key = article.closest('[data-row-key]')?.getAttribute('data-row-key');
        if (!key || !/^e:[1-9]\d*$/.test(key)) continue;
        const id = Number(key.slice(2));
        if (Number.isSafeInteger(id)) next.push({ bubble, nativeImages: !!bubble.querySelector('[data-transcript-images]'), id: id as EntryRecord["id"] });
      }
      setTargets(old => old.length === next.length && old.every((t, i) => t.bubble === next[i]?.bubble && t.id === next[i]?.id && t.nativeImages === next[i]?.nativeImages) ? old : next);
    };
    const relevant = `${fileChip}, [data-transcript-images]`;
    const changed = (nodes: NodeList) => Array.from(nodes).some(node => node instanceof Element &&
      (node.matches(relevant) || node.querySelector(relevant)));
    const observer = new MutationObserver(records => {
      for (const r of records) {
        if (r.target instanceof Element && r.target.closest('[data-main-foot], [data-transcript-answer], [data-inline-sent-media]')) continue;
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
function attachments(entry: EntryRecord, fileType: MentionTypeEntry) {
  const mentions = entry.kind === ChatEntry.kind ? (entry.data as unknown as ChatData).mentions : inputMentions(entry);
  return sentMedia(mentions, fileType);
}

function LoadedPhoto({ files, item, bubble }: { files: PlainAccess<typeof Files>; item: Attachment; bubble: HTMLElement }) {
  const [src, failed] = useImageURL(files, item.path);
  if (!src) return null;
  return <button type="button" title={item.label} aria-label={`Preview ${item.label}`}
    onClick={e => { e.stopPropagation(); bubble.querySelectorAll<HTMLButtonElement>(pictureChip)[item.index]?.click(); }}>
    <img src={src} alt={item.label} decoding="async" onError={failed} />
  </button>;
}

function SentItem({ session, item, bubble }: { session: SessionId; item: Attachment; bubble: HTMLElement }) {
  const hold = useHeld(Files, { workspace: session, machine: item.machine }, [] as const);
  if (hold.kind !== 'ready') return null;
  if (item.kind === 'image') return <LoadedPhoto files={hold.held.plain} item={item} bubble={bubble} />;
  return <Stream kind={item.kind} files={hold.held.plain} path={item.path} label={item.label} />;
}

// Only immutable committed ids, scoped to this reader and its conversation.
// Cache file subjects, never the entry, its text, display permissions or a download ticket.
const manifests = new WeakMap<Reader, Map<number, Attachment[]>>();
type GalleryProps = { session: SessionId; fileType: MentionTypeEntry };
function SentGallery({ reader, bubble, nativeImages, id, session, fileType }: Target & GalleryProps & { reader: Reader }) {
  const run = useEffectEvent(useAction().overlap);
  const [items, setItems] = useState<Attachment[]>([]);
  useEffect(() => {
    const cancel = new AbortController();
    const load = async () => {
      const cached = manifests.get(reader)?.get(id);
      if (cached) { setItems(cached); return; }
      const result = await run(async context => {
        const page = await reader.entries({ minEntry: id, maxEntry: id, limit: 1 }, withAbortSignal(cancel.signal, context));
        const entry = page.items[0] as EntryRecord | undefined;
        return entry?.id === id ? attachments(entry, fileType) : undefined;
      });
      if (cancel.signal.aborted || result.kind !== 'done' || !result.value) return;
      const map = manifests.get(reader) ?? new Map<number, Attachment[]>();
      map.set(id, result.value);
      if (map.size > 64) map.delete(map.keys().next().value!);
      manifests.set(reader, map);
      setItems(result.value);
    };
    const observer = new IntersectionObserver(records => {
      if (records.some(r => r.isIntersecting)) { observer.disconnect(); void load(); }
    }, { root: bubble.closest('[data-transcript-scroller]'), rootMargin: '96px 0px' });
    observer.observe(bubble);
    return () => { observer.disconnect(); cancel.abort(); };
  }, [reader, id, bubble, fileType]);
  if (!items.length) return null;
  return <div className={styles.sent} data-inline-sent-media="">
    {items.map((item, i) => item.kind === 'image' && nativeImages ? null :
      <SentItem key={i} session={session} item={item} bubble={bubble} />)}
  </div>;
}

export const SentMedia = memo(function SentMedia({ root, session, conversation, fileType }: GalleryProps & { root: HTMLElement; conversation: ConversationKey }) {
  const targets = useTargets(root, conversation);
  const hold = useHeld(AgentConversation, targets.length ? { session, conversation } : undefined, [] as const);
  const reader = hold.kind === 'ready' ? hold.held.can.read : undefined;
  if (!reader) return null;
  return <>{targets.map(({ bubble, id, nativeImages }) => createPortal(
    <SentGallery nativeImages={nativeImages} session={session} fileType={fileType} reader={reader} bubble={bubble} id={id} />, bubble, `${session}/${conversation}/${id}`
  ))}</>;
});
