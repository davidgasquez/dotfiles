import { SentImages } from "./sent.tsx";
import { Composer, type ComposerValue } from "@earendil-works/elanor-react";
import { isFullPath, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { createPortal, type PlainAccess, useHeld } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useImageURL } from "./image-url.ts";
import { maxBytes, raster } from "./plugin.ts";
import styles from "./preview.module.css";

type Chip = { id: string; label: string; kind: string; type?: string; subject?: unknown };
type Picture = { id: string; label: string; path?: string; machine?: MachineId };

function pictures(value: ComposerValue<Chip>): Picture[] {
  const result: Picture[] = [];
  for (const chip of value) {
    if (typeof chip === "string") continue;
    const { id, label, kind, type, subject } = chip;
    if (kind === "upload" && raster(label)) result.push({ id, label });
    if (kind !== "mention" || type !== "pi.files.file" || !subject || typeof subject !== "object") continue;
    const { path, machine } = subject as Record<string, unknown>;
    if (typeof path === "string" && isFullPath(path) && raster(path) && !label.endsWith("/") &&
        typeof machine === "string" && /^[^/\\?#%\s]{1,200}$/.test(machine) && machine !== "." && machine !== "..") {
      result.push({ id, label, path, machine: machine as MachineId });
    }
  }
  return result;
}

const same = (a: Picture[], b: Picture[]) => a.length === b.length && a.every((p, i) => {
  const q = b[i]!;
  return p.id === q.id && p.path === q.path && p.machine === q.machine && p.label === q.label;
});

// Files on the new-session screen aren't uploaded until send. Pair File objects only with the
// new upload IDs created by this exact picker, paste or drop. Never change the upload flow.
function usePending(field: HTMLElement | null, items: Picture[]) {
  const actions = Composer.useActions<Chip>();
  const [local, setLocal] = useState(new Map<string, File>());
  useEffect(() => {
    if (!field) return;
    const abort = new AbortController();
    const options = { capture: true, signal: abort.signal };
    const capture = (list: FileList | null | undefined) => {
      if (!list?.length) return;
      const files = Array.from(list).filter(f => f.size <= maxBytes && raster(f.name) && /^image\/(png|jpeg|webp|gif|avif)$/.test(f.type));
      if (!files.length) return;
      const before = new Set(pictures(actions.getValue()).map(item => item.id));
      // Let the composer's own event handler create the chips first.
      setTimeout(() => {
        if (abort.signal.aborted) return;
        const added = new Map<string, File>();
        for (const p of pictures(actions.getValue())) {
          if (p.machine || before.has(p.id)) continue;
          const i = files.findIndex(file => file.name === p.label);
          if (i !== -1) added.set(p.id, files.splice(i, 1)[0]!);
        }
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

function Thumbnail({ src, label }: { src: string; label: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [bad, setBad] = useState(false);
  if (bad) return <span className={styles.missing} title={label}>{label}</span>;
  return <>
    <button className={styles.zoom} type="button" title={label} aria-label={`Preview ${label}`} onClick={() => dialog.current?.showModal()}>
      <img src={src} alt={label} draggable={false} onError={() => setBad(true)} />
    </button>
    <dialog ref={dialog} className={styles.lightbox} aria-label={label} onKeyDown={e => e.stopPropagation()}>
      <button type="button" aria-label="Close preview" onClick={() => dialog.current?.close()}>
        <img src={src} alt={label} />
        <span aria-hidden="true">×</span>
      </button>
    </dialog>
  </>;
}

function Pending({ file }: { file: File }) {
  const [src, set] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <Thumbnail src={src} label={file.name} /> : null;
}

function Loaded({ files, path, label }: { files: PlainAccess<typeof Files>; path: string; label: string }) {
  const [src] = useImageURL(files, path);
  if (src === null) return <span className={styles.missing} title={label}>{label}</span>;
  return src ? <Thumbnail src={src} label={label} /> : null;
}

function Mention({ workspace, machine, path, label }: { workspace: WorkspaceId; machine: MachineId; path: string; label: string }) {
  const hold = useHeld(Files, { workspace, machine }, [] as const);
  if (hold.kind === "loading") return null;
  return hold.kind === "ready" ? <Loaded files={hold.held.plain} path={path} label={label} /> : <span className={styles.missing}>{label}</span>;
}

export function ComposerImages({ where, focus }: ComposerButtonProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [field, setField] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setField(anchor.current?.closest<HTMLElement>("[data-composer-field]") ?? null), []);
  const items = Composer.useValue<Chip, Picture[]>(pictures, same);
  const actions = Composer.useActions<Chip>();
  const status = Composer.useStatus();
  const local = usePending(field, items);
  // Elanor owns the editable DOM. Only mark matching chip hosts for styling, never rewrite their contents.
  useLayoutEffect(() => {
    const prompt = field?.querySelector("[data-message]");
    if (!prompt || !items.length) return;
    const ids = new Set(items.map(item => item.id));
    const mark = (node: Node) => {
      if (node instanceof HTMLElement && node.dataset.chipId !== undefined)
        node.toggleAttribute("data-inline-image-chip", ids.has(node.dataset.chipId));
    };
    prompt.querySelectorAll("[data-chip-id]").forEach(mark);
    // Undo or editor reconciliation can replace a chip host without changing the list of pictures.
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
    {root && where.session && where.conversation ? <SentImages root={root} session={where.session} conversation={where.conversation} /> : null}
    {field && items.length > 0 ? createPortal(
    <div className={styles.strip} role="group" aria-label="Attached images" data-inline-image-strip="">
      {items.map(({ id, path, machine, label }) => {
        const file = local.get(id);
        return <div key={id} className={styles.tile}>
          {path && machine ? <Mention key={`${machine}:${path}`} workspace={where.workspace} machine={machine} path={path} label={label} /> :
            file ? <Pending file={file} /> : <span className={styles.missing}>{label}</span>}
          <button type="button" className={styles.remove} title={`Remove ${label}`} aria-label={`Remove ${label}`}
            onClick={() => remove(id)} disabled={status.disabled || status.readOnly}>×</button>
        </div>;
      })}
    </div>, field) : null}</>;
}
