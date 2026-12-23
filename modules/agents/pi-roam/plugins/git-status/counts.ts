import type { ChangedFiles } from "@earendil-works/pi-roam/v1/vcs";
import type { Counts } from "./plugin.ts";

export const empty: Counts = { files: 0, added: 0, removed: 0, coverage: "complete" };

// A grouped folder's file count already includes its descendants. Expand
// nested groups for line counts only, with bounded work per sidebar row.
export async function summary(read: (folder?: string) => Promise<ChangedFiles>): Promise<Counts> {
  const top = await read();
  const files = top.folders.reduce((sum, group) => sum + group.files, top.files.length);
  const listed = [...top.files];
  const groups = [...top.folders];
  let partial = top.cut;
  for (let i = 0; i < groups.length && !partial; i++) {
    if (files > 500 || i >= 5) { partial = true; break; }
    const sub = await read(groups[i]!.path);
    listed.push(...sub.files);
    groups.push(...sub.folders);
    partial = sub.cut;
  }
  let added = 0, removed = 0;
  for (const file of listed) {
    added += file.additions;
    removed += file.deletions;
  }
  // Only a cut at the root loses files from the total; a cut inside a
  // group loses lines, but the root already counted that group's files.
  const coverage = top.cut ? "truncated" : partial ? "filesOnly" : "complete";
  return { files, added, removed, coverage };
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const minimum = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1, roundingMode: "floor" });
export const lines = (n: number) => compact.format(n);

export function badge({ added, removed, files, coverage }: Counts) {
  const truncated = coverage === "truncated";
  const partial = coverage !== "complete";
  const unit = files === 1 ? "file" : "files";
  const label = `${truncated ? "At least " : ""}${files} changed ${unit}, ${added} lines added, ${removed} removed${partial ? " (partial counts)" : ""}`;
  const fileText = partial || added + removed === 0
    ? `${truncated ? minimum.format(files) + "+" : lines(files)} ${unit}`
    : undefined;
  return { label, fileText };
}
