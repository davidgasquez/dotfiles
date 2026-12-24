import { checkValue, SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ConversationKey, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ChatEntry, type ChatData } from "@earendil-works/pi-roam/v1/sessions";
import { type Access, createPortal, type EntryRecord, type PlainAccess, useAction, useHeld, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { memo, useEffect, useEffectEvent, useState } from "react";
import { type MentionTypeEntry, MentionTypes } from "@earendil-works/pi-roam/v1/web/mentions";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { useImageURL } from "./image-url.ts";
import { type Attachment, sentMedia } from "./media.ts";
import { Thumbnail } from "./thumbnail.tsx";
import { Stream } from "./player.tsx";
import styles from "./preview.module.css";

type Reader = Access<typeof AgentConversation, "read">;
type Target = { bubble: HTMLElement; nativeImages: number; id: EntryRecord["id"] };
const fileChip = '[data-mention-open="pi.files.file"]';
const user = '[data-transcript-user="own"], [data-transcript-user="person"]';

// No user-bubble slot. Bind to the transcript itself, including when a
// viewer has no composer. Never infer the session from the active tab.
type Transcript = { root: HTMLElement; session: SessionId; conversation: ConversationKey };

export function SentMedia() {
  const fileType = useRegistry(MentionTypes)?.get("pi.files.file")?.value;
  const [views, setViews] = useState<Transcript[]>([]);
  useEffect(() => {
    const scan = () => {
      const views: Transcript[] = [];
      for (const root of document.querySelectorAll<HTMLElement>("[data-transcript]")) {
        const owner = root.closest<HTMLElement>("[data-coding-session], [data-transcript-session]");
        const session = owner?.dataset.codingSession ?? owner?.dataset.transcriptSession;
        const conversation = root.dataset.transcript;
        if (checkValue(SessionId, session) || checkValue(ConversationKey, conversation)) continue;
        views.push({ root, session: session as SessionId, conversation: conversation as ConversationKey });
      }
      setViews(views);
    };
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.type === "attributes" ||
        [...change.addedNodes, ...change.removedNodes].some(node => node instanceof Element &&
          (node.matches("[data-transcript]") || node.querySelector("[data-transcript]"))))) scan();
    });
    observer.observe(document.body, { childList: true, subtree: true,
      attributeFilter: ["data-transcript", "data-coding-session", "data-transcript-session"] });
    scan();
    return () => observer.disconnect();
  }, []);
  return fileType && views.map((view, index) =>
    <TranscriptMedia key={`${view.session}/${view.conversation}/${index}`} {...view} fileType={fileType} />);
}

// Track the nodes, not their displayed filenames: several attachments can be named image.png.
function useTargets(root: HTMLElement, conversation: ConversationKey) {
  const [targets, setTargets] = useState<Target[]>([]);
  useEffect(() => {
    const scan = () => {
      const next: Target[] = [];
      // Most sessions have no file chips. Query once, not once per message.
      let previous: Element | null = null;
      for (const chip of root.querySelectorAll(fileChip)) {
        const article = chip.closest(user);
        if (!article || article === previous || article.closest('[data-transcript]')?.getAttribute('data-transcript') !== conversation) continue;
        previous = article;
        const bubble = article.firstElementChild;
        if (!(bubble instanceof HTMLElement) || !bubble.contains(chip)) continue;
        const key = article.closest('[data-row-key]')?.getAttribute('data-row-key');
        if (!key || !/^e:[1-9]\d*$/.test(key)) continue;
        const id = Number(key.slice(2));
        if (Number.isSafeInteger(id)) next.push({ bubble, nativeImages: bubble.querySelectorAll('[data-transcript-images] [data-transcript-image]').length, id: id as EntryRecord["id"] });
      }
      setTargets(old => old.length === next.length && old.every((t, i) => t.bubble === next[i]?.bubble && t.id === next[i]?.id && t.nativeImages === next[i]?.nativeImages) ? old : next);
    };
    const relevant = `${fileChip}, [data-transcript-images], [data-transcript-image]`;
    const changed = (nodes: NodeList) => Array.from(nodes).some(node => node instanceof Element &&
      (node.matches(relevant) || node.querySelector(relevant)));
    const observer = new MutationObserver(records => {
      for (const r of records) {
        if (r.target instanceof Element && r.target.closest('[data-main-foot], [data-transcript-answer], [data-inline-sent-media]')) continue;
        if (r.type === "attributes" || changed(r.addedNodes) || changed(r.removedNodes)) { scan(); break; }
      }
    });
    observer.observe(root, { subtree: true, childList: true, attributeFilter: ["data-row-key", "data-mention-open", "data-transcript-user"] });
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

function LoadedPhoto({ files, item }: { files: PlainAccess<typeof Files>; item: Attachment }) {
  const [src, failed] = useImageURL(files, item.path);
  // Open the actual photo, not an ordinal in a changing set of quick-look buttons.
  return src ? <Thumbnail src={src} label={item.label} failed={failed} /> : null;
}

function SentItem({ session, item }: { session: SessionId; item: Attachment }) {
  const hold = useHeld(Files, { workspace: session, machine: item.machine }, [] as const);
  if (hold.kind !== 'ready') return null;
  if (item.kind === 'image') return <LoadedPhoto files={hold.held.plain} item={item} />;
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
  // A partial native grid has no mapping to the file subjects. Keep all
  // file previews in that case rather than silently dropping a missing one.
  const photos = items.filter(item => item.kind === "image").length;
  const shown = nativeImages === photos ? items.filter(item => item.kind !== "image") : items;
  if (!shown.length) return null;
  return <div className={styles.sent} data-inline-sent-media="" onMouseDown={e => e.stopPropagation()}>
    {shown.map((item, i) => <SentItem key={i} session={session} item={item} />)}
  </div>;
}

const TranscriptMedia = memo(function TranscriptMedia({ root, session, conversation, fileType }: GalleryProps & { root: HTMLElement; conversation: ConversationKey }) {
  const targets = useTargets(root, conversation);
  const hold = useHeld(AgentConversation, targets.length ? { session, conversation } : undefined, [] as const);
  const reader = hold.kind === 'ready' ? hold.held.can.read : undefined;
  if (!reader) return null;
  return <>{targets.map(({ bubble, id, nativeImages }) => createPortal(
    <SentGallery nativeImages={nativeImages} session={session} fileType={fileType} reader={reader} bubble={bubble} id={id} />, bubble, `${session}/${conversation}/${id}`
  ))}</>;
});
