import { defineFacet, Translations, withAbortSignal, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Components, componentOf, plugin, useAction, useHeld, useMessages, usePageSlot, usePageView } from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { useEffect, useRef, useState } from "react";
import { badge, lines } from "./counts.ts";
import { pollDelay, pollStatus } from "./poll.ts";
import { ProjectLine } from "../project-icons/contract.web.ts";
import { messages, gitStatusPlugin, Status, type Counts } from "./plugin.ts";
import styles from "./status.module.css";

const cached = plugin(gitStatusPlugin.name).pageSlot<Counts | undefined>("counts", { initial: undefined });
const NO_READ = [] as const;

function Totals({ workspace }: { workspace: WorkspaceId }) {
  const page = useDrawnPage(usePageView());
  const delay = pollDelay(page.kind === "app" ? page.path : [], workspace);
  const held = useHeld(Status, { workspace }, NO_READ);
  const status = held.kind === "ready" ? held.held.plain : undefined;
  const { overlap } = useAction(status);
  const { t } = useMessages(messages);
  const [counts, setCounts] = usePageSlot(cached, workspace);
  const previous = useRef(delay);
  useEffect(() => {
    if (!status) return;
    const immediate = delay <= previous.current;
    previous.current = delay;
    return pollStatus(delay, async signal => {
      const result = await overlap(ctx => status.read({}, withAbortSignal(signal, ctx)));
      if (!signal.aborted && result.kind === "done") setCounts(result.value);
    }, immediate);
  }, [status, delay, overlap, setCounts]);
  if (held.kind === "unavailable" || !counts?.files) return null;
  const { added, removed } = counts;
  const { label, fileText } = badge(counts, t);
  return <span data-git-status="" className={styles.counts} role="img" aria-label={label} title={label}>
    {fileText ? <span>{fileText}</span> : <>
      {added > 0 && <span className={styles.plus}>+{lines(added)}</span>}
      {removed > 0 && <span className={styles.minus}>−{lines(removed)}</span>}
    </>}
  </span>;
}

function GitLine({ row }: { row: RailRow }) {
  const marker = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const item = marker.current?.closest("[data-coding-item]")?.firstElementChild;
    if (!item) return;
    const observer = new IntersectionObserver(entries => setVisible(entries.at(-1)?.isIntersecting ?? false));
    observer.observe(item);
    return () => observer.disconnect();
  }, []);
  return <span ref={marker}>{visible && <Totals key={row.workspace} workspace={row.workspace} />}</span>;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(Components, [componentOf(ProjectLine, GitLine)]);
});
