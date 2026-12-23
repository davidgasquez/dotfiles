/** Epoch milliseconds, percentages in [0,100], °C and bytes/sec. Rates need a previous sample. */
export interface MetricPoint {
  at: number;
  cpu: number | null;
  memory: number;
  gpu: number | null;
  cpuTemp: number | null;
  gpuTemp: number | null;
  read: number | null;
  write: number | null;
  rx: number | null;
  tx: number | null;
}

export interface Metrics extends MetricPoint {
  history: MetricPoint[];
  cores: (number | null)[];
  load: number[];
  mhz: number | null;
  /** All capacities in bytes. Pressure is PSI 'some' over 10s, in percent. */
  ram: { total: number; used: number; available: number; cache: number; pressure: number | null };
  swap: { total: number; used: number };
  zram: { original: number; physical: number } | null;
  vram: { total: number; used: number } | null;
  gpuWatts: number | null;
  temperatures: { name: string; celsius: number }[];
  fans: { name: string; rpm: number }[];
  interfaces: { name: string; rx: number | null; tx: number | null }[];
  /** CPU % of one logical core. RSS bytes. */
  processes: { pid: number; name: string; cpu: number | null; rss: number }[];
  alerts: { key: string; title: string; evidence: string }[];
}
