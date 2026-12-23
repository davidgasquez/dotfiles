import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { Files } from "@earendil-works/pi-roam/v1/files";
import { type PlainAccess, useAction } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent, useState } from "react";
import { maxBytes, previewable } from "./media.ts";
import { PreviewPool } from "./preview-pool.ts";

const previews = new PreviewPool();
export function PreviewHold() {
  useEffect(() => () => previews.clear(), []);
  return null;
}

export function useImageURL(files: PlainAccess<typeof Files>, path: string) {
  const [shown, setShown] = useState<{ key: string; url: string | null; failed: (() => void) | undefined }>();
  const ask = useEffectEvent(useAction(files).overlap);
  const key = previews.key(files, path);
  useEffect(() => {
    return previews.show(key, async signal => {
      const result = await ask(async context => {
        const ctx = withAbortSignal(signal, context);
        const info = await files.info({ path }, ctx);
        signal.throwIfAborted();
        if (info.kind !== 'file' || info.size > maxBytes) return null;
        const cached = previews.reuse(key, info);
        if (cached) return cached;
        const ticket = await files.download({ path, lasts: 'once' }, ctx);
        const response = await fetch(ticket.url, { signal, redirect: 'error' });
        if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) return null;
        const blob = await response.blob();
        signal.throwIfAborted();
        if (!previewable(blob)) return null;
        previews.store(key, info, blob);
        return blob;
      });
      if (result.kind === 'done' && result.value) return result.value;
      if (!signal.aborted) previews.drop(key);
      return null;
    }, (url, failed) => setShown({ key, url, failed }));
  }, [files, key, path]);
  const current = shown?.key === key ? shown : undefined;
  return [current?.url, current?.failed] as const;
}
