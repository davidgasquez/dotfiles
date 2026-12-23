import { readFile, readdir } from "node:fs/promises";
import { loadavg } from "node:os";
import {
  cpuCounters,
  cpuUsage,
  createHistory,
  memoryInfo,
  processInfo,
  rates,
  sustainedAlerts,
  topProcesses,
} from "./metrics-logic.ts";
import { network, optional, sensors, storage } from "./metrics-sensors.ts";
import type { Metrics } from "./metrics-types.ts";

// Linux auxiliary vector: AT_PAGESZ and AT_CLKTCK on x86_64/aarch64 (little endian).
async function processUnits() {
  const aux = await readFile("/proc/self/auxv").catch(() => null);
  let pageSize = 4096;
  let hz = 100;
  for (let offset = 0; aux && offset + 16 <= aux.length; offset += 16) {
    const tag = aux.readUInt32LE(offset);
    if (tag === 6) pageSize = aux.readUInt32LE(offset + 8);
    if (tag === 17) hz = aux.readUInt32LE(offset + 8);
  }
  return { pageSize, hz };
}

async function processes(pageSize: number) {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const rows: NonNullable<ReturnType<typeof processInfo>>[] = [];
  // Avoid queuing every PID into libuv (and holding hundreds of descriptors).
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      while (pids.length) {
        const row = processInfo(await optional(`/proc/${pids.pop()}/stat`), pageSize);
        if (row) rows.push(row);
      }
    }),
  );
  return rows;
}

async function collect(pageSize: number) {
  const at = Date.now();
  const time = performance.now();
  const [stat, mem, psi, cpuinfo, io, net, hardware, tasks] = await Promise.all([
    readFile("/proc/stat", "utf8"),
    readFile("/proc/meminfo", "utf8"),
    optional("/proc/pressure/memory"),
    optional("/proc/cpuinfo"),
    storage(),
    network(),
    sensors(),
    processes(pageSize),
  ]);
  const clocks = Array.from(cpuinfo.matchAll(/^cpu MHz\s*:\s*([\d.]+)/gm), (m) => Number(m[1]));
  const mhz = clocks.length ? Math.round(clocks.reduce((a, b) => a + b, 0) / clocks.length) : null;
  return { at, time, mhz, cpu: cpuCounters(stat), mem: memoryInfo(mem, psi), io, net, hardware, tasks };
}

/** A local Linux monitor. Callers control cadence; concurrent requests share one sample. */
export function createMonitor() {
  const remember = createHistory();
  let prev: Awaited<ReturnType<typeof collect>> | undefined;
  let units: Awaited<ReturnType<typeof processUnits>> | undefined;
  let running: Promise<Metrics> | undefined;

  async function measure(): Promise<Metrics> {
    units ??= await processUnits();
    const now = await collect(units.pageSize);
    const seconds = prev ? (now.time - prev.time) / 1000 : 0;
    const { cpu, cores } = cpuUsage(now.cpu, prev?.cpu);
    const disk = rates(now.io.disk, prev?.io.disk, seconds);
    const net = rates(now.net.physical, prev?.net.physical, seconds);
    const { rows } = rates(now.net.links, prev?.net.links, seconds);
    const interfaces = rows.map(({ name, first, second }) => ({ name, rx: first, tx: second }));
    const processes = topProcesses(now.tasks, prev?.tasks ?? [], seconds * units.hz);
    const { gpu, cpuTemp, gpuTemp } = now.hardware;
    const point = {
      at: now.at,
      cpu,
      memory: now.mem.memory,
      gpu,
      cpuTemp,
      gpuTemp,
      read: disk.first,
      write: disk.second,
      rx: net.first,
      tx: net.second,
    };
    const history = remember(point);
    prev = now;
    return {
      ...point,
      ...now.mem,
      ...now.hardware,
      cores,
      mhz: now.mhz,
      load: loadavg(),
      zram: now.io.zram,
      processes,
      interfaces,
      history,
      alerts: sustainedAlerts(history),
    };
  }

  return {
    sample(): Promise<Metrics> {
      return (running ??= measure().finally(() => {
        running = undefined;
      }));
    },
  };
}
