import type { MetricPoint, Metrics } from "./metrics-types.ts";

export const missing = "—";
export const percent = (n: number | null) => (n == null ? missing : `${Math.round(n)}%`);
export const temperature = (n: number | null) => (n == null ? missing : `${Math.round(n)}°C`);
export const rate = (n: number | null) => (n == null ? missing : `${bytes(n)}/s`);
export const date = (ms: number | null) =>
  ms == null
    ? missing
    : new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour12: false });
export function bytes(n: number | null) {
  if (n == null) return missing;
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, n)) / 10));
  const v = n / 1024 ** i;
  return `${Number(v.toFixed(i && v < 100 ? 1 : 0))} ${units[i]}`;
}
export function uptime(seconds: number) {
  if (seconds < 3600) return seconds < 60 ? "<1m" : Math.floor(seconds / 60) + "m";
  const h = Math.floor(seconds / 3600);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${Math.floor(seconds / 60) % 60}m`;
}

export type Field = Exclude<keyof MetricPoint, "at">;
export const ranges = { "5m": 300, "1h": 3600, "6h": 21600, "24h": 86400 };
export type Range = keyof typeof ranges;

// A range limits the oldest reading, not the x-axis. A young monitor shows its
// actual history from edge to edge, including the elapsed time between samples.
export function windowOf(m: Metrics, range: Range) {
  const cutoff = m.at - ranges[range] * 1000;
  const points: MetricPoint[] = m.history.filter((p) => p.at >= cutoff && p.at < m.at);
  points.push(m);
  return { points, from: points[0]!.at, to: m.at };
}
export type Timeline = ReturnType<typeof windowOf>;

export function coverage(ms: number) {
  if (ms > 0 && ms < 1000) return "<1s";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const remainder = m < 60 ? seconds % 60 : m % 60;
  const major = m < 60 ? `${m}m` : `${Math.floor(m / 60)}h`;
  return remainder ? `${major} ${remainder}${m < 60 ? "s" : "m"}` : major;
}

// Search by timestamp rather than index: the chart contains both 5 s samples and
// older 5 min averages. Select an actual observation, even when crossing a gap.
export function nearest(points: MetricPoint[], at: number) {
  let left = 0,
    right = points.length - 1;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (points[mid]!.at < at) left = mid + 1;
    else right = mid;
  }
  return left > 0 && at - points[left - 1]!.at < points[left]!.at - at ? left - 1 : left;
}

export function xPosition({ from, to }: Timeline, at: number) {
  return to === from ? 100 : ((at - from) / (to - from)) * 100;
}
export function yPosition(n: number, ceiling: number) {
  return 98 - Math.min(1, Math.max(0, n / ceiling)) * 96;
}

export function trace(timeline: Timeline, field: Field, ceiling: number) {
  let line = "",
    area = "";
  let previous: number | null = null;
  for (const point of timeline.points) {
    const n = point[field];
    const gap = timeline.to - point.at > 15 * 60_000 ? 10 * 60_000 : 90_000;
    const connected = previous !== null && point.at - previous <= gap;
    // Close each fill separately so an outage never becomes a slope to zero.
    if (previous !== null && (!connected || n == null)) area += "V98Z";
    if (n == null) {
      previous = null;
      continue;
    }
    const lastX = (xPosition(timeline, point.at) * 10).toFixed(2);
    const y = yPosition(n, ceiling).toFixed(2);
    // Zero-length segments with round caps give isolated observations a dot.
    line += connected ? `L${lastX},${y}` : `M${lastX},${y}h0`;
    area += connected ? `L${lastX},${y}` : `M${lastX},98V${y}`;
    previous = point.at;
  }
  if (previous !== null) area += "V98Z";
  return { line, area };
}
