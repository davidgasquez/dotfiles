import type { PathRow, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";

export function pollDelay(path: readonly PathRow[], workspace: WorkspaceId) {
  const current = path.findLast(part => part.kind === Project.name);
  return current?.workspace === workspace ? 8000 : 60000;
}

export function pollStatus(delay: number, read: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let queued = false;
  async function refresh() {
    if (document.hidden || signal.aborted) return;
    if (reading) { queued = true; return; }
    clearTimeout(timer);
    reading = true;
    queued = false;
    await read(signal);
    reading = false;
    // Focus and visibility events during one read need only one fresh scan.
    if (!signal.aborted) timer = setTimeout(refresh, queued ? 0 : delay);
  }
  void refresh();
  window.addEventListener("focus", refresh, { signal });
  document.addEventListener("visibilitychange", refresh, { signal });
  return () => { controller.abort(); clearTimeout(timer); };
}
