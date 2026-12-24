import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import { messages } from "./messages.ts";
import styles from "./preview.module.css";

export function Thumbnail({ src, label, failed }: { src: string | null | undefined; label: string; failed: (() => void) | undefined }) {
  const { t } = useMessages(messages);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  if (src === undefined) return null;
  if (src === null) return <span className={styles.missing} title={label}>{label}</span>;
  return <>
    <button className={styles.zoom} type="button" title={label} aria-label={t("preview", label)}
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
      <img src={src} alt={label} loading="lazy" draggable={false} onError={failed} />
    </button>
    <dialog ref={dialog} className={styles.lightbox} aria-label={label} onKeyDown={e => e.stopPropagation()}
      onClose={() => setOpen(false)} onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
      <button type="button" aria-label={t("close")} onClick={() => dialog.current?.close()}>
        {open && <img src={src} alt={label} />}
        <span aria-hidden="true">×</span>
      </button>
    </dialog>
  </>;
}
