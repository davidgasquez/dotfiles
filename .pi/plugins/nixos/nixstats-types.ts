export type MaintenanceJob = {
  name: string;
  status: "idle" | "running" | "failed" | "unknown";
  lastStatus: "success" | "failed" | "skipped" | "unknown";
  lastBoot: "current" | "previous" | "unknown";
  lastMs: number | null;
  nextMs: number | null;
};

export type NixStats = {
  at: number;
  host: string;
  os: string;
  kernel: string;
  uptimeSec: number;
  bootSec: number | null;
  typicalBootSec: number | null;
  pinMatches: boolean | null;
  pins: { name: string; revision: string; at: number | null }[];
  recentGenerations: { id: number; at: number }[];
  nixVersion: string | null;
  generation: number | null;
  generations: number | null;
  generationMs: number | null;
  rebootNeeded: boolean | null;
  profileActive: boolean | null;
  git: { branch: string; commit: string; changes: number; ahead: number; behind: number } | null;
  filesystems: { path: string; totalBytes: number; freeBytes: number }[];
  storePaths: number | null;
  /** Sum of registered NAR sizes, not on-disk usage. */
  storeNarBytes: number | null;
  builds: string[] | null;
  failedUnits: string[] | null;
  jobs: MaintenanceJob[];
  alerts: { key: string; title: string; evidence: string }[];
};
