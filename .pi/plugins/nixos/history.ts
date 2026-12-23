import type { Static } from "@earendil-works/pi-roam/v1";
import type { Book, RunRecord } from "./contract.ts";
import { suggestions } from "./inbox.ts";
import type { Run } from "./model.ts";

type Record = Static<typeof RunRecord>;
type Fact = { row: string; attention: string; summary: unknown };

// Read the same facts the Coding rail uses, never open a worker just to check on a past run.
export function activity(records: Record[], facts: Fact[], now: number): Run[] {
  return records.map((record): Run => {
    if (record.error) return { ...record, status: "failed" };
    const recent = now - record.started < 15_000;
    if (!record.session)
      return recent
        ? { ...record, status: "starting" }
        : { ...record, status: "failed", error: "Interrupted before the agent session opened." };
    const fact = facts.find((item) => item.row === record.session);
    if (fact?.attention === "failed") return { ...record, status: "failed" };
    if (fact?.attention === "working") return { ...record, status: "running" };
    // A worker's very first report may arrive after the initial send returns.
    const summary = fact?.summary as { answeredAt?: number; run?: string } | undefined;
    if (recent && !summary?.answeredAt && summary?.run !== "stopped") return { ...record, status: "starting" };
    return { ...record, status: fact ? "idle" : "unavailable" };
  });
}

export function running(run: Run) {
  return run.status === "starting" || run.status === "running";
}

export function overview(book: Static<typeof Book>, facts: Fact[], now: number) {
  const runs = activity(book.runs, facts, now);
  const recommendations = suggestions(book.items, now).map((item) =>
    item.status === "accepted" && runs.some((run) => run.recommendation === item.id && running(run))
      ? { ...item, status: "running" as const }
      : item,
  );
  return { runs, recommendations };
}
