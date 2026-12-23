import { defineFacet, withAbortSignal, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Components, componentOf, plugin, useAction, useHeld, usePageView } from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { useEffect, useRef, useState } from "react";
import { badge, lines } from "./counts.ts";
import { pollDelay, pollStatus } from "./poll.ts";
import { Status, type Counts } from "./plugin.ts";
import styles from "./status.module.css";

// Project Icons owns Coding's single row registration for this kind.
const projectLine = plugin("david.project-icons").component<{ row: RailRow }>("project-line");

function Totals({ workspace }: { workspace: WorkspaceId }) {
  const page = useDrawnPage(usePageView());
  const delay = pollDelay(page.kind === "app" ? page.path : [], workspace);
  const held = useHeld(Status, { workspace }, [] as const);
  const status = held.kind === "ready" ? held.held.plain : undefined;
  const { overlap } = useAction(status);
  const [counts, setCounts] = useState<Counts>();
  useEffect(() => {
    if (!status) return;
    return pollStatus(delay, async signal => {
      const result = await overlap(ctx => status.read({}, withAbortSignal(signal, ctx)));
      if (!signal.aborted) setCounts(result.kind === "done" ? result.value : undefined);
    });
  }, [status, delay, overlap]);
  if (!status || !counts?.files) return null;
  const { added, removed } = counts;
  const { label, fileText } = badge(counts);
  return <span data-git-status="" className={styles.counts} role="img" aria-label={label} title={label}>
    {fileText ? <span>{fileText}</span> : <>
      {added > 0 && <span className={styles.plus}>+{lines(added)}</span>}
      {removed > 0 && <span className={styles.minus}>−{lines(removed)}</span>}
    </>}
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
