import { SentMedia } from "./sent.tsx";
import { Composer, type ComposerValue } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { createPortal, type PlainAccess, useHeld, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { type MentionTypeEntry, MentionTypes } from "@earendil-works/pi-roam/v1/web/mentions";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useImageURL } from "./image-url.ts";
import { fileSubject, mediaKind, type MediaKind, pendingMedia } from "./media.ts";
import { Stream, Player } from "./player.tsx";
import styles from "./preview.module.css";

type Chip = { id: string; label: string; kind: string; type?: string; subject?: unknown };
type Item = { media: MediaKind; id: string; label: string; path?: string; machine?: MachineId };

function attachments(value: ComposerValue<Chip>, file: MentionTypeEntry | undefined): Item[] {
  const result: Item[] = [];
  for (const chip of value) {
    if (typeof chip === "string") continue;
    const { id, label, kind } = chip;
    const subject = kind === "mention" ? fileSubject(chip, file) : undefined;
    const media = mediaKind(subject?.path ?? (kind === "upload" ? label : ""));
    if (media) result.push({ id, label, media, ...subject });
  }
  return result;
}

const same = (a: Item[], b: Item[]) => a.length === b.length && a.every((p, i) => {
  const q = b[i]!;
  return p.id === q.id && p.path === q.path && p.machine === q.machine && p.label === q.label;
});

// Files on the new-session screen aren't uploaded until send. Pair File objects only with the
// new upload IDs created by this exact picker, paste or drop. Never change the upload flow.
function usePending(field: HTMLElement | null, items: Item[]) {
  const actions = Composer.useActions<Chip>();
  const [local, setLocal] = useState(new Map<string, File>());
  useEffect(() => {
    if (!field) return;
    const abort = new AbortController();
    const options = { capture: true, signal: abort.signal };
    const capture = (list: FileList | null | undefined) => {
      if (!list?.length) return;
      const files = Array.from(list).filter(file => mediaKind(file.name));
      if (!files.length) return;
      const uploads = () => actions.getValue().filter((chip): chip is Chip => typeof chip !== "string" && chip.kind === "upload");
      const before = new Set(uploads().map(chip => chip.id));
      // Let the composer's own event handler create the chips first.
      setTimeout(() => {
        if (abort.signal.aborted) return;
        const added = pendingMedia(files, uploads().filter(chip => !before.has(chip.id)));
        if (added.size) setLocal(old => new Map([...old, ...added]));
      }, 0);
    };
    field.addEventListener("change", e => { if (e.target instanceof HTMLInputElement && e.target.type === "file") capture(e.target.files); }, options);
    field.addEventListener("paste", e => capture(e.clipboardData?.files), options);
    const drop = field.closest<HTMLElement>("[data-attach-drop]") ?? field;
    drop.addEventListener("drop", e => capture(e.dataTransfer?.files), options);
    return () => abort.abort();
  }, [actions, field]);
  useEffect(() => {
    if (!local.size) return;
    const keep = new Set(items.filter(p => !p.machine).map(p => p.id));
    if ([...local.keys()].some(id => !keep.has(id))) setLocal(new Map([...local].filter(([id]) => keep.has(id))));
  }, [items, local]);
  return local;
}

function Thumbnail({ src, label, failed }: { src: string | null | undefined; label: string; failed: (() => void) | undefined }) {
  const dialog = useRef<HTMLDialogElement>(null);
  if (src === undefined) return null;
  if (src === null) return <span className={styles.missing} title={label}>{label}</span>;
  return <>
    <button className={styles.zoom} type="button" title={label} aria-label={`Preview ${label}`} onClick={() => dialog.current?.showModal()}>
      <img src={src} alt={label} draggable={false} onError={failed} />
    </button>
    <dialog ref={dialog} className={styles.lightbox} aria-label={label} onKeyDown={e => e.stopPropagation()}>
      <button type="button" aria-label="Close preview" onClick={() => dialog.current?.close()}>
        <img src={src} alt={label} />
        <span aria-hidden="true">×</span>
      </button>
    </dialog>
  </>;
}

function Pending({ file, media }: { file: File; media: MediaKind }) {
  const [src, set] = useState<string | null>();
  const bad = src === null;
  useEffect(() => {
    if (bad) return;
    const url = URL.createObjectURL(file);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [file, bad]);
  if (media !== "image") return src ? <Player tile kind={media} label={file.name} src={src} /> : null;
  return <Thumbnail src={src} label={file.name} failed={() => set(null)} />;
}

function Loaded({ files, path, label }: { files: PlainAccess<typeof Files>; path: string; label: string }) {
  const [src, failed] = useImageURL(files, path);
  return <Thumbnail src={src} label={label} failed={failed} />;
}

function Mention({ workspace, machine, path, label, media }: { media: MediaKind; workspace: WorkspaceId; machine: MachineId; path: string; label: string }) {
  const hold = useHeld(Files, { workspace, machine }, [] as const);
  if (hold.kind === "loading") return null;
  if (hold.kind !== "ready") return <span className={styles.missing}>{label}</span>;
  return media === "image" ? <Loaded files={hold.held.plain} path={path} label={label} /> :
    <Stream tile kind={media} label={label} files={hold.held.plain} path={path} />;
}

export function ComposerMedia({ where, focus }: ComposerButtonProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [field, setField] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setField(anchor.current?.closest<HTMLElement>("[data-composer-field]") ?? null), []);
  const fileType = useRegistry(MentionTypes)?.get("pi.files.file")?.value;
  const items = Composer.useValue<Chip, Item[]>(value => attachments(value, fileType), same);
  const actions = Composer.useActions<Chip>();
  const status = Composer.useStatus();
  const local = usePending(field, items);
  // Elanor owns the editable DOM. Only mark matching chip hosts for styling, never rewrite their contents.
  useLayoutEffect(() => {
    const prompt = field?.querySelector("[data-message]");
    if (!prompt || !items.length) return;
    const ids = new Set(items.filter(item => item.media === "image").map(item => item.id));
    const mark = (node: Node) => {
      if (node instanceof HTMLElement && node.dataset.chipId !== undefined)
        node.toggleAttribute("data-inline-image-chip", ids.has(node.dataset.chipId));
    };
    prompt.querySelectorAll("[data-chip-id]").forEach(mark);
    // Undo or editor reconciliation can replace a chip host without changing the list of attachments.
    const observer = new MutationObserver(records => {
      for (const change of records) change.addedNodes.forEach(mark);
    });
    observer.observe(prompt, { childList: true });
    return () => {
      observer.disconnect();
      prompt.querySelectorAll("[data-inline-image-chip]").forEach(node => node.removeAttribute("data-inline-image-chip"));
    };
  }, [field, items]);
  function remove(id: string) {
    // Use current editor offsets, not positions from before the user typed. Every chip takes one unit.
    if (field?.querySelector("[data-message][data-composing]")) return;
    let start = 0;
    for (const segment of actions.getValue()) {
      if (typeof segment !== "string" && segment.id === id) {
        if (actions.insert([], { at: { start, end: start + 1 } })) focus();
        return;
      }
      start += typeof segment === "string" ? segment.length : 1;
    }
  }
  // The slot lives in Controls. Portal to that same composer's flex field, outside its editable text.
  const root = field?.closest<HTMLElement>("[data-attach-drop]");
  return <><span ref={anchor} hidden />
    {root && fileType && where.session && where.conversation ? <SentMedia root={root} fileType={fileType} session={where.session} conversation={where.conversation} /> : null}
    {field && items.length > 0 ? createPortal(
    <div className={styles.strip} role="group" aria-label="Attached media" data-inline-media-strip="">
      {items.map(({ id, path, machine, label, media }) => {
        const file = local.get(id);
        return <div key={id} className={styles.tile}>
          {path && machine ? <Mention media={media} key={`${machine}:${path}`} workspace={where.workspace} machine={machine} path={path} label={label} /> :
            file ? <Pending media={media} file={file} /> : <span className={styles.missing}>{label}</span>}
          <button type="button" className={styles.remove} title={`Remove ${label}`} aria-label={`Remove ${label}`}
            onClick={() => remove(id)} disabled={status.disabled || status.readOnly}>×</button>
        </div>;
      })}
    </div>, field) : null}</>;
}
