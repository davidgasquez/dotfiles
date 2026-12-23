import type { MetricPoint, Metrics } from "./metrics-types.ts";

export const round = (x: number) => Math.round(x * 10) / 10;
export const numbers = (line: string) => line.trim().split(/\s+/).map(Number);

export function memoryInfo(info: string, psi: string) {
  const fields = new Map(
    Array.from(info.matchAll(/^(\w+):\s+(\d+) kB/gm), (m) => [m[1], Number(m[2]) * 1024] as const),
  );
  const total = fields.get("MemTotal");
  const available = fields.get("MemAvailable");
  if (!total || available === undefined) throw new Error("Missing system memory counters");
  const cache = (fields.get("Cached") ?? 0) + (fields.get("SReclaimable") ?? 0);
  const swap = fields.get("SwapTotal") ?? 0;
  const pressure = Number(/^some avg10=([\d.]+)/m.exec(psi)?.[1]);
  return {
    ram: { total, available, used: total - available, cache, pressure: Number.isFinite(pressure) ? pressure : null },
    swap: { total: swap, used: swap - (fields.get("SwapFree") ?? 0) },
    memory: round(((total - available) * 100) / total),
  };
}

/** Linux accounts guest time inside user/nice already; iowait isn't busy CPU time. */
export function cpuCounters(stat: string) {
  const counters = new Map<string, { total: number; idle: number }>();
  for (const [, name, line] of stat.matchAll(/^(cpu\d*) +(.+)$/gm)) {
    const times = numbers(line!).slice(0, 8);
    counters.set(name!, { total: times.reduce((a, b) => a + b, 0), idle: times[3]! + times[4]! });
  }
  if (!counters.has("cpu")) throw new Error("Missing CPU counters");
  return counters;
}

export function cpuUsage(now: ReturnType<typeof cpuCounters>, prev?: ReturnType<typeof cpuCounters>) {
  const usage = (id: string) => {
    const next = now.get(id)!;
    const last = prev?.get(id);
    if (!last || next.total <= last.total || next.idle < last.idle) return null;
    return round(Math.max(0, 1 - (next.idle - last.idle) / (next.total - last.total)) * 100);
  };
  return { cpu: usage("cpu"), cores: [...now.keys()].filter((id) => id !== "cpu").map(usage) };
}

/** Only read comm, never arguments or environment. Parentheses and newlines are legal in comm. */
export function processInfo(stat: string, pageSize: number) {
  const end = stat.lastIndexOf(")");
  if (end < 0) return null;
  const name = stat
    .slice(stat.indexOf("(") + 1, end)
    .replace(/\s+/g, " ")
    .trim();
  const fields = stat.slice(end + 2).split(" ", 22); // index 0 = state (field 3)
  const pid = Number.parseInt(stat, 10);
  const ticks = Number(fields[11]) + Number(fields[12]);
  const rss = Number(fields[21]) * pageSize;
  if (!Number.isFinite(ticks + rss + pid)) return null;
  return { pid, name, ticks, rss, start: fields[19] };
}

type Processes = NonNullable<ReturnType<typeof processInfo>>[];
export function topProcesses(now: Processes, prev: Processes, elapsedTicks: number) {
  const previous = new Map(prev.map((p) => [p.pid, p]));
  const rows = now.map(({ pid, name, start, ticks, rss }) => {
    const old = previous.get(pid);
    const cpu =
      old && start === old.start && ticks >= old.ticks && elapsedTicks > 0
        ? round((100 * (ticks - old.ticks)) / elapsedTicks)
        : null;
    return { pid, name, cpu, rss };
  });
  const busy = rows
    .filter((p) => p.cpu)
    .sort((a, b) => b.cpu! - a.cpu!)
    .slice(0, 8);
  const big = rows.sort((a, b) => b.rss - a.rss).slice(0, 8);
  return [...new Set([...busy, ...big])];
}

export type Counters = Map<string, [number, number]>;

/** Calculate per-device deltas before summing, so adding a disk cannot create a spike. */
export function rates(now: Counters, prev: Counters | undefined, seconds: number) {
  const rows = Array.from(now, ([name, [a, b]]) => {
    const before = prev?.get(name);
    const rate = (x: number, old?: number) =>
      old !== undefined && x >= old && seconds > 0 ? Math.round((x - old) / seconds) : null;
    return { name, first: rate(a, before?.[0]), second: rate(b, before?.[1]) };
  });
  const total = (key: "first" | "second") =>
    rows.some((row) => row[key] !== null) ? rows.reduce((sum, row) => sum + (row[key] ?? 0), 0) : null;
  return { rows, first: total("first"), second: total("second") };
}

const minute = 60_000;

function average(points: MetricPoint[]): MetricPoint {
  const mean = (key: keyof MetricPoint) => {
    const values = points.map((p) => p[key]).filter((n) => n !== null);
    return values.length ? round(values.reduce((a, b) => a + b, 0) / values.length) : null;
  };
  return {
    at: points.at(-1)!.at,
    cpu: mean("cpu"),
    gpu: mean("gpu"),
    memory: mean("memory")!,
    cpuTemp: mean("cpuTemp"),
    gpuTemp: mean("gpuTemp"),
    read: mean("read"),
    write: mean("write"),
    rx: mean("rx"),
    tx: mean("tx"),
  };
}

/** Raw points for at least 15 min, then 5-minute averages. Keep at most one day in memory. */
export function createHistory() {
  const recent: MetricPoint[] = [];
  let older: MetricPoint[] = [];
  return (point: MetricPoint) => {
    if ((recent.at(-1)?.at ?? -1) >= point.at) {
      recent.length = 0;
      older = [];
    }
    recent.push(point);
    const bucket = (p: MetricPoint) => Math.floor(p.at / (5 * minute));
    while (bucket(recent[0]!) < bucket(point) - 3) {
      const first = bucket(recent[0]!);
      older.push(
        average(
          recent.splice(
            0,
            recent.findIndex((p) => bucket(p) !== first),
          ),
        ),
      );
    }
    older = older.filter((p) => point.at - p.at <= 24 * 60 * minute);
    if (recent.length > 300) recent.shift();
    return [...older, ...recent];
  };
}

export function sustainedAlerts(points: MetricPoint[]): Metrics["alerts"] {
  const alerts: Metrics["alerts"] = [];
  const latest = points.at(-1);
  if (!latest) return alerts;
  function check(
    key: "cpu" | "memory" | "gpuTemp" | "cpuTemp",
    label: string,
    threshold: number,
    unit: string,
    minutes: number,
  ) {
    let last = latest!.at;
    for (let i = points.length - 1; i >= 0; i--) {
      const point = points[i]!;
      const value = point[key];
      if (value === null || value < threshold || last - point.at > 90_000) break;
      if (latest!.at - point.at >= minutes * minute) {
        alerts.push({
          key,
          title: `High ${label}`,
          evidence: `${label} at or above ${threshold}${unit} for at least ${minutes} min. Latest: ${latest![key]}${unit}.`,
        });
        break;
      }
      last = point.at;
    }
  }
  check("cpu", "CPU utilization", 90, "%", 5);
  check("memory", "memory utilization", 95, "%", 3);
  check("cpuTemp", "CPU temperature", 90, "°C", 2);
  check("gpuTemp", "GPU edge temperature", 85, "°C", 2);
  return alerts;
}
