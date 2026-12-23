import { readFile, readdir, readlink } from "node:fs/promises";
import { basename } from "node:path";
import { numbers, round, type Counters } from "./metrics-logic.ts";
import type { Metrics } from "./metrics-types.ts";

// Sensors and processes can disappear between enumeration and reading.
export const optional = (path: string) =>
  readFile(path, "utf8").then(
    (s) => s.trim(),
    () => "",
  );
const entries = (path: string) => readdir(path).catch((): string[] => []);
async function numeric(path: string) {
  const raw = await optional(path);
  return raw && Number.isFinite(Number(raw)) ? Number(raw) : null;
}

export async function storage() {
  const disk: Counters = new Map();
  let original = 0;
  let physical = 0;
  let compressed = false;
  // Whole devices only; don't double-count partitions, encrypted mappings or loop devices.
  await Promise.all(
    (await entries("/sys/block")).map(async (name) => {
      if (/^zram\d+$/.test(name)) {
        const [bytes, , allocated] = numbers(await optional(`/sys/block/${name}/mm_stat`));
        if (bytes !== undefined && allocated !== undefined) {
          original += bytes;
          physical += allocated;
          compressed = true;
        }
      } else if (/^(nvme\d+n\d+|[sv]d[a-z]+|mmcblk\d+|xvd[a-z]+)$/.test(name)) {
        const fields = numbers(await optional(`/sys/block/${name}/stat`));
        // Linux diskstats uses 512-byte sectors regardless of logical block size.
        if (fields.length >= 7) disk.set(name, [fields[2]! * 512, fields[6]! * 512]);
      }
    }),
  );
  return { disk, zram: compressed ? { original, physical } : null };
}

export async function network() {
  const links: Counters = new Map();
  const virtual = new Set(await entries("/sys/devices/virtual/net"));
  const lines = (await optional("/proc/net/dev")).split("\n");
  for (const line of lines) {
    const [id, values] = line.split(":");
    const name = id?.trim();
    if (!name || name === "lo" || !values) continue;
    const fields = numbers(values);
    if (fields.length >= 9) links.set(name, [fields[0]!, fields[8]!]);
  }
  // Tunnels such as tailscale0 are still listed individually.
  const physical = new Map([...links].filter(([name]) => !virtual.has(name)));
  return { links, physical: physical.size ? physical : links };
}

/** Prefer the largest AMD adapter; read only its matching hwmon temperature and power. */
async function adapter() {
  const root = "/sys/class/drm";
  const names = (await entries(root)).filter((name) => /^card\d+$/.test(name));
  const cards = await Promise.all(
    names.map(async (name) => {
      const path = `${root}/${name}/device`;
      const [total, used, gpu, monitors] = await Promise.all([
        numeric(`${path}/mem_info_vram_total`),
        numeric(`${path}/mem_info_vram_used`),
        numeric(`${path}/gpu_busy_percent`),
        entries(`${path}/hwmon`),
      ]);
      const vram = total && used !== null ? { total, used } : null;
      return { gpu, vram, monitor: monitors[0] };
    }),
  );
  // Keep the same device as load shifts; do not switch adapters based on utilization.
  const rank = (card: (typeof cards)[number]) => card.vram?.total ?? (card.gpu !== null ? 1 : 0);
  return cards.sort((a, b) => rank(b) - rank(a))[0];
}

export async function sensors() {
  const [card, devices] = await Promise.all([adapter(), entries("/sys/class/hwmon")]);
  let cpuTemp: number | null = null;
  let gpuTemp: number | null = null;
  let gpuWatts: number | null = null;
  const fans: Metrics["fans"] = [];
  const temperatures: Metrics["temperatures"] = [];
  await Promise.all(
    devices.map(async (id) => {
      const path = `/sys/class/hwmon/${id}`;
      const [chip, files] = await Promise.all([optional(`${path}/name`), entries(path)]);
      const gpu = card?.monitor === id;
      // Distinguish the controller and composite sensors of multiple NVMe drives.
      const device = chip === "nvme" ? basename(await readlink(`${path}/device`).catch(() => id)) : chip || id;
      if (gpu) {
        const watts = (await numeric(`${path}/power1_average`)) ?? (await numeric(`${path}/power1_input`));
        if (watts !== null) gpuWatts = round(watts / 1e6);
      }
      const sensors = files.filter((f) => /^(fan|temp)\d+_input$/.test(f));
      await Promise.all(
        sensors.map(async (file) => {
          const key = file.split("_")[0]!;
          const [value, label] = await Promise.all([numeric(`${path}/${file}`), optional(`${path}/${key}_label`)]);
          if (value === null) return;
          const name = `${device} · ${label || key}`;
          if (key.startsWith("fan")) {
            fans.push({ name, rpm: value });
            return;
          }
          const celsius = round(value / 1e3);
          if (celsius < -40 || celsius > 150) return;
          temperatures.push({ name, celsius });
          if (/^(k10temp|coretemp|zenpower|cpu_thermal|cpu-thermal)$/.test(chip)) {
            cpuTemp = Math.max(cpuTemp ?? celsius, celsius);
          }
          if (gpu && key === "temp1") gpuTemp = celsius;
        }),
      );
    }),
  );
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return {
    gpu: card?.gpu ?? null,
    vram: card?.vram ?? null,
    gpuWatts,
    cpuTemp,
    gpuTemp,
    temperatures: temperatures.sort(byName),
    fans: fans.sort(byName),
  };
}
