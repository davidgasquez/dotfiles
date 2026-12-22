import { defineFacet, withAbortSignal, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Components, componentOf, plugin, useAction, useHeld, usePageView } from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { useEffect, useRef, useState } from "react";
import { lines } from "./counts.ts";
import { Status, type Counts } from "./plugin.ts";
import styles from "./status.module.css";

// Project Icons owns Coding's single row registration for this kind.
const projectLine = plugin("david.project-icons").component<{ row: RailRow }>("project-line");

function Totals({ workspace }: { workspace: WorkspaceId }) {
  const page = useDrawnPage(usePageView());
  const active = page.kind === "app" && page.path.some(part => part.workspace === workspace);
  const held = useHeld(Status, { workspace }, [] as const);
  const status = held.kind === "ready" ? held.held.plain : undefined;
  const { overlap } = useAction(status);
  const [counts, setCounts] = useState<Counts>();
  useEffect(() => {
    if (!status) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let reading = false;
    async function refresh() {
      if (reading || document.hidden || !status) return;
      window.clearTimeout(timer);
      reading = true;
      const result = await overlap(ctx => status.read({}, withAbortSignal(signal, ctx)));
      reading = false;
      if (signal.aborted) return;
      setCounts(result.kind === "done" ? result.value : undefined);
      timer = window.setTimeout(refresh, active ? 8000 : 60000);
    }
    void refresh();
    window.addEventListener("focus", refresh, { signal });
    document.addEventListener("visibilitychange", refresh, { signal });
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [status, active, overlap]);
  if (!status || !counts?.files) return null;
  const { added, removed, files, partial } = counts;
  const label = `${files} changed file${files === 1 ? "" : "s"}, ${added} lines added, ${removed} removed${partial ? " (partial counts)" : ""}`;
  return <span data-git-status="" className={styles.counts} role="img" aria-label={label} title={label}>
    {!partial && added > 0 && <span className={styles.plus}>+{lines(added)}</span>}
    {!partial && removed > 0 && <span className={styles.minus}>−{lines(removed)}</span>}
    {(partial || added + removed === 0) && <span>{lines(files)} {files === 1 ? "file" : "files"}</span>}
  </span>;
}

function ProjectLine({ row }: { row: RailRow }) {
  const marker = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const item = marker.current?.closest("[data-coding-item]")?.firstElementChild;
    if (!item) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(item);
    return () => observer.disconnect();
  }, []);
  return <span ref={marker}>{visible && <Totals key={row.workspace} workspace={row.workspace} />}</span>;
}

export default defineFacet((_host, self) => {
  self.contribute(Components, [componentOf(projectLine, ProjectLine)]);
});
