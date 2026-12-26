import type { Daily } from "./plugin.ts";

export type Group = "model" | "provider" | "session" | "day";
type Counts = Pick<Daily, "input" | "output" | "cacheRead" | "cacheWrite" | "cost">;

// Antigravity's totalTokens may be the last context size, not the consumption across its tool rounds.
export function tokens(row: Counts) {
  return row.input + row.cacheRead + row.cacheWrite + row.output;
}

export function summarize(rows: readonly Daily[], group: Group) {
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const groups = new Map<string, { key: string; tokens: number; cost: number }>();
  let missing = false;
  for (const row of rows) {
    const key = row[group];
    const item = groups.get(key) ?? { key, tokens: 0, cost: 0 };
    item.tokens += tokens(row);
    item.cost += row.cost;
    groups.set(key, item);
    if (!row.cost && tokens(row)) missing = true;
    totals.input += row.input;
    totals.output += row.output;
    totals.cacheRead += row.cacheRead;
    totals.cacheWrite += row.cacheWrite;
    totals.cost += row.cost;
  }
  const prompt = totals.input + totals.cacheRead + totals.cacheWrite;
  const rate = prompt ? totals.cacheRead / prompt : undefined;
  const items = [...groups.values()].sort((a, b) => group === "day" ? b.key.localeCompare(a.key) : b.cost - a.cost || b.tokens - a.tokens);
  return { totals, items, rate, missing };
}
