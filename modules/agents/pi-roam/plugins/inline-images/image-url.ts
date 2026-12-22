import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { Files } from "@earendil-works/pi-roam/v1/files";
import { type PlainAccess, useAction } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent, useState } from "react";
import { maxBytes } from "./plugin.ts";
import { DisplayURLs, PreviewPool } from "./preview-pool.ts";

const previews = new PreviewPool();
const displays = new DisplayURLs();
export function useImageURL(files: PlainAccess<typeof Files>, path: string) {
  const [shown, setShown] = useState<{ key: string; url: string | null }>();
  const ask = useEffectEvent(useAction().overlap);
  const key = previews.key(files, path);
  useEffect(() => {
    let active = true;
    let lease: ReturnType<DisplayURLs["acquire"]> | undefined;
    const task = previews.join(key, async signal => {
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
        if (blob.size > maxBytes || !/^image\/(png|jpeg|gif|webp|avif)$/.test(blob.type)) return null;
        previews.store(key, info, blob);
        return blob;
      });
      if (result.kind === 'done' && result.value) return result.value;
      if (!signal.aborted) previews.drop(key);
      return null;
    });
    void task.promise.then(blob => {
      if (!active) return;
      if (blob) lease = displays.acquire(blob);
      setShown({ key, url: lease?.url ?? null });
    });
    return () => { active = false; task.release(); lease?.release(); };
  }, [files, key, path]);
  return [shown?.key === key ? shown.url : undefined, () => { previews.drop(key); setShown({ key, url: null }); }] as const;
}
