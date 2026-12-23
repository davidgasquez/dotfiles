import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cpuCounters,
  cpuUsage,
  createHistory,
  memoryInfo,
  processInfo,
  rates,
  sustainedAlerts,
  topProcesses,
} from "../metrics-logic.ts";
import type { MetricPoint } from "../metrics-types.ts";
import { createMonitor } from "../metrics.ts";

test("CPU rates ignore guest duplication and count iowait as idle; first sample is unknown", () => {
  const prev = cpuCounters("cpu  10 0 0 20 0 0 0 0 0 0\ncpu0 10 0 0 20 0 0 0 0 0 0\n");
  const now = cpuCounters("cpu  15 0 0 22 3 0 0 0 3 0\ncpu0 15 0 0 22 3 0 0 0 3 0\n");
  assert.deepEqual(cpuUsage(now), { cpu: null, cores: [null] });
  assert.deepEqual(cpuUsage(now, prev), { cpu: 50, cores: [50] });
  assert.equal(cpuUsage(prev, now).cpu, null);
});

test("memory uses available including reclaimable cache; PSI optional", () => {
  const mem = `MemTotal: 100 kB\nMemFree: 1 kB\nMemAvailable: 45 kB\nCached: 40 kB\nSReclaimable: 3 kB\nSwapTotal: 4 kB\nSwapFree: 2 kB`;
  const { ram, memory, swap } = memoryInfo(mem, "some avg10=1.23 avg60=4.0");
  assert.equal(memory, 55);
  assert.equal(ram.cache, 43 * 1024);
  assert.equal(ram.pressure, 1.23);
  assert.equal(swap.used, 2048);
  assert.equal(memoryInfo(mem, "").ram.pressure, null);
  assert.throws(() => memoryInfo("", ""));
});

test("I/O: hot-plug and counter resets do not cause bogus spikes", () => {
  const now = new Map<string, [number, number]>([
    ["a", [200, 150]],
    ["b", [8000, 9000]],
  ]);
  assert.equal(rates(now, undefined, 0).first, null);
  const measured = rates(now, new Map([["a", [100, 160]]]), 5);
  assert.equal(measured.first, 20);
  assert.equal(measured.second, null);
  assert.equal(measured.rows[1]?.first, null);
});

test("PID reuse breaks the delta; comm can contain spaces and closing parentheses", () => {
  const p = processInfo("19 (fake) task) S 0 0 0 0 0 0 0 0 0 0 100 50 0 0 0 0 0 0 42 10000 20", 16384)!;
  assert.deepEqual(p, { pid: 19, start: "42", ticks: 150, name: "fake) task", rss: 327680 });
  const first = { ...p, ticks: 0 };
  assert.equal(topProcesses([p], [first], 100)[0]?.cpu, 150);
  assert.equal(topProcesses([p], [{ ...first, start: "1" }], 100)[0]?.cpu, null);
  assert.equal(processInfo("", 4096), null);
});

const minute = 60_000;
const point = (at: number): MetricPoint => ({
  at,
  cpu: 95,
  gpu: null,
  memory: 97,
  cpuTemp: 91,
  gpuTemp: 65,
  read: 20,
  write: 0,
  rx: null,
  tx: null,
});

test("alerts require sustained observations, not peaks or gaps", () => {
  const points = Array.from({ length: 6 }, (_, index) => point(index * minute));
  assert.deepEqual(
    sustainedAlerts(points).map((a) => a.key),
    ["cpu", "memory", "cpuTemp"],
  );
  assert.deepEqual(sustainedAlerts(points.slice(0, 2)), []);
  assert.deepEqual(sustainedAlerts([...points, point(8 * minute)]), []);
  assert.deepEqual(sustainedAlerts([...points, { ...point(6 * minute), cpu: null, memory: 30, cpuTemp: 40 }]), []);
});

test("history aggregates older points, keeps recent resolution, expires points after 24 hours", () => {
  const remember = createHistory();
  for (let i = 0; i < 20; i++) remember({ ...point(i * minute), cpu: i, rx: i ? 4 : null });
  const history = remember(point(20 * minute));
  assert.equal(history.length, 17);
  assert.equal(history[0]?.cpu, 2);
  assert.equal(history[0]?.rx, 4);
  assert.equal(history[0]?.gpu, null);
  assert.equal(history.at(-2)?.cpu, 19);
  for (let i = 21; i < 60 * 25; i++) remember(point(i * minute));
  const day = remember(point(60 * 25 * minute));
  assert.ok(day.length < 310);
  assert.ok(day[0]!.at >= 60 * minute);
  assert.deepEqual(remember(point(100)), [point(100)]);
});

test(
  "local Linux sampling shares concurrent requests and produces serializable metrics",
  {
    skip: process.platform !== "linux",
  },
  async () => {
    const monitor = createMonitor();
    const [a, b] = await Promise.all([monitor.sample(), monitor.sample()]);
    assert.equal(a, b);
    assert.equal(a.cpu, null);
    assert.ok(a.ram.total > 0);
    const next = await monitor.sample();
    assert.ok(next.cores.length > 0);
    assert.equal(next.history.length, 2);
    assert.ok(next.processes.length <= 16);
    assert.deepEqual(JSON.parse(JSON.stringify(next)), next);
  },
);
