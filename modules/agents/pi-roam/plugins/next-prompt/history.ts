import { type Context, ResetEntry, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import type { EntryId, EntryRecord, RunEndApi } from "@earendil-works/pi-roam/v1/worker";

// Scan only as far as the start of this run, not an arbitrary number of tool
// rounds. Retain the answer and at most one page of context, not tool payloads.
export async function history(api: Pick<RunEndApi, "entries">, first: EntryId, answer: EntryId,
    signal: AbortSignal, ctx: Context): Promise<EntryRecord[]> {
  if (signal.aborted) return [];
  const query = { maxEntryId: answer, order: "descending" } as const;
  const bounded = withAbortSignal(signal, ctx);
  let final: EntryRecord | undefined;
  let cursor;
  do {
    const page = await api.entries(query, 16, cursor, bounded);
    if (signal.aborted) return [];
    final ??= page.items[0];
    if (final?.id !== answer) return [];
    for (const [i, entry] of page.items.entries()) {
      if (entry.id < first || ResetEntry.is(entry)) return [];
      const author = inputAuthor(entry);
      if (author?.kind === "person") return [final, ...page.items.slice(i)];
      // Progress reports and agent messages steering a person's run aren't
      // the person. Never send their content, or borrow a person from a prior run.
      if (author?.kind === "plugin" || (!author && entry.model?.[0]?.role === "user")) return [];
      if (entry.id === first) return [];
    }
    cursor = page.next;
  } while (cursor);
  return [];
}
