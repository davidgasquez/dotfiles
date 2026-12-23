import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bytes,
  coverage,
  nearest,
  xPosition,
  missing,
  percent,
  rate,
  temperature,
  trace,
  uptime,
  windowOf,
} from "../ui-data.ts";
import type { MetricPoint, Metrics } from "../metrics-types.ts";

const sample = (at: number, cpu: number | null): MetricPoint => ({
  at,
  cpu,
  memory: 12,
  gpu: null,
  cpuTemp: null,
  gpuTemp: null,
  read: null,
  write: null,
  rx: null,
  tx: null,
});

test("dashboard distinguishes unavailable readings from empty or idle resources", () => {
  assert.equal(bytes(null), missing);
  assert.equal(percent(null), missing);
  assert.equal(temperature(null), missing);
  assert.equal(rate(0), "0 B/s");
  assert.equal(percent(0), "0%");
  assert.equal(bytes(1024 ** 3 * 1.5), "1.5 GiB");
  assert.equal(rate(2048), "2 KiB/s");
  assert.equal(uptime(25), "<1m");
  assert.equal(uptime(75), "1m");
  assert.equal(uptime(25 * 3600), "1d 1h");
});

test("range keeps actual sample positions without duplication or invented history", () => {
  const m = { ...sample(500000, 30), history: [sample(0, 20), sample(400000, 40), sample(500000, 30)] } as Metrics;
  const timeline = windowOf(m, "5m");
  assert.deepEqual(
    timeline.points.map((p) => p.at),
    [400000, 500000],
  );
  assert.equal(timeline.from, 400000);
  assert.match(trace(timeline, "cpu", 100).line, /^M0\.00,59\.60/);
  assert.equal(trace(timeline, "gpu", 100).line, "");
  assert.equal(windowOf(m, "1h").points.length, 3);
});

test("missing sensor readings and sampling interruptions split the graph", () => {
  const points = [sample(0, 0), sample(5000, null), sample(10000, 50), sample(15000, 75), sample(295000, 100)];
  const { line: path, area } = trace({ points, from: 0, to: 300000 }, "cpu", 100);
  assert.equal(path.match(/M/g)?.length, 3);
  assert.equal(area.match(/Z/g)?.length, 3);
  assert.ok(path.includes("L50.00,26.00"));
});

test("a single new reading stays at the live edge; no invented trend or bad SVG coordinates", () => {
  const m = { ...sample(5000, 0), history: [] } as unknown as Metrics;
  const t = windowOf(m, "24h");
  assert.equal(t.to, t.from);
  assert.equal(xPosition(t, t.to), 100);
  assert.deepEqual(trace(t, "gpu", 100), { area: "", line: "" });
  assert.equal(trace(t, "cpu", 100).line, "M1000.00,98.00h0");
});

test("the chart expands short histories, preserving irregular intervals and reporting elapsed coverage", () => {
  const m = { ...sample(30_000, 20), history: [sample(0, 20), sample(6_000, 10)] } as Metrics;
  const t = windowOf(m, "6h");
  assert.equal(xPosition(t, 6_000), 20);
  assert.equal(coverage(t.to - t.from), "30s");
  assert.equal(coverage(250), "<1s");
  assert.equal(coverage(360_000), "6m");
  assert.equal(coverage(3660_000), "1h 1m");
  assert.equal(coverage(86400_000), "24h");
});

test("the cursor snaps by reading time even around sparse samples and outside the chart", () => {
  const points = [sample(0, 42), sample(300000, 11), sample(305000, 16)];
  assert.equal(nearest(points, -100), 0);
  assert.equal(nearest(points, 5), 0);
  assert.equal(nearest(points, 290000), 1);
  assert.equal(nearest(points, 302500), 2);
  assert.equal(nearest(points, 500000), 2);
});
