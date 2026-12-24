import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { Files } from "@earendil-works/pi-roam/v1/files";
import { type PlainAccess, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { messages } from "./messages.ts";
import styles from "./preview.module.css";

type PlayerProps = { kind: "audio" | "video"; label: string; tile?: boolean };
type StreamProps = PlayerProps & { files: PlainAccess<typeof Files>; path: string };

// A URL belongs to one mounted player and viewer. Unlike an image ticket, it must survive
// multiple range requests for seeking. Retry issues a new ticket, including after expiry.
export function Stream({ files, path, ...props }: StreamProps) {
  const box = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ files: typeof files; path: string; url: string | null }>();
  const ask = useEffectEvent(useAction(files).overlap);
  useEffect(() => {
    const cancel = new AbortController();
    const { signal } = cancel;
    async function load() {
      const answer = await ask(ctx => files.download({ path, lasts: "day" }, withAbortSignal(signal, ctx)));
      if (!signal.aborted) setResult({ files, path, url: answer.kind === "done" ? answer.value.url : null });
    }
    const observer = new IntersectionObserver(records => {
      if (!signal.aborted && records.some(record => record.isIntersecting)) {
        observer.disconnect();
        void load();
      }
    }, { rootMargin: "160px" });
    observer.observe(box.current!);
    return () => { observer.disconnect(); cancel.abort(); };
  }, [files, path, attempt]);
  const src = result?.files === files && result.path === path ? result.url : undefined;
  return <div ref={box} className={props.tile ? styles.tileStream : styles.stream} data-inline-stream={props.kind}>
    <Player {...props} src={src} retry={() => { setResult(undefined); setAttempt(n => n + 1); }} />
  </div>;
}

// A pending upload has a browser object URL instead of a Files ticket.
export function Player({ src, kind, label, tile, retry }: PlayerProps & { src: string | null | undefined; retry?: () => void }) {
  const { t } = useMessages(messages);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string>();
  const Tag = kind;
  const controls = src === undefined ? <small>{t("loading")}</small> : !src || src === failed ? <div className={styles.failure} role="status">
    {t("playback", label)}
    {retry && <button type="button" className={styles.retry} onClick={() => { setFailed(undefined); retry(); }}>{t("retry")}</button>}
  </div> : <Tag controls playsInline={kind === "video"} preload="metadata" src={src} aria-label={label}
    className={styles.player} onError={() => setFailed(src)} ref={stopOnRemoval} />;
  if (!tile) return controls;
  return <>
    <button className={styles.zoom} type="button" title={label} aria-label={t("preview", label)}
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
      {kind === "video" && src && src !== failed && <video muted playsInline preload="metadata" src={src} aria-hidden="true" />}
      <span className={styles.badge} aria-hidden="true">{kind === "video" ? "▶" : "♫"}</span>
    </button>
    <dialog ref={dialog} className={styles.playback} aria-label={label} onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
      onClose={() => setOpen(false)} onKeyDown={e => e.stopPropagation()}>
      <header>{label}<button type="button" aria-label={t("close")} onClick={() => dialog.current?.close()}>×</button></header>
      {open && controls}
    </dialog>
  </>;
}

// Detached media can otherwise keep playing after closing the dialog or switching sessions.
function stopOnRemoval(element: HTMLMediaElement | null) {
  if (element) return () => { element.pause(); };
}
