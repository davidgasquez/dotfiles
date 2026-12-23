import { execFile } from "node:child_process";
import { lstat, readFile, readdir, readlink, realpath, stat, statfs } from "node:fs/promises";
import { hostname, release, uptime } from "node:os";
import { promisify } from "node:util";
import {
  buildUsers,
  failed,
  health,
  jobs,
  maintenance,
  liveFailures,
  pinMatches,
  skipped,
  parseGit,
  pinnedInputs,
  previousBoots,
  started,
} from "./nixstats-parse.ts";
import type { NixStats } from "./nixstats-types.ts";

const bin = "/run/current-system/sw/bin";
const run = promisify(execFile);

// Only fixed commands, no shell or inherited environment overrides. Missing
// tools and denied queries leave their own fields unknown, not falsely healthy.
async function probe(program: string, ...args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run(program, args, {
      env: { LC_ALL: "C", PATH: bin, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
      encoding: "utf8",
      timeout: 3000,
      killSignal: "SIGKILL",
      maxBuffer: 512 * 1024,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

const profiles = "/nix/var/nix/profiles";
const generationPattern = /^system-(\d+)-link$/;

async function profile() {
  const [links, target, active, selected, running, configured] = await Promise.all([
    readdir(profiles).catch(() => null),
    readlink(`${profiles}/system`).catch(() => null),
    realpath("/run/current-system").catch(() => null),
    realpath(`${profiles}/system`).catch(() => null),
    realpath("/run/booted-system/kernel").catch(() => null),
    realpath("/run/current-system/kernel").catch(() => null),
  ]);
  const recent = (links ?? [])
    .flatMap((name) => {
      const match = generationPattern.exec(name);
      return match ? [Number(match[1])] : [];
    })
    .sort((a, b) => b - a)
    .slice(0, 12);
  const recentGenerations = (
    await Promise.all(
      recent.map(async (id) => {
        const row = await lstat(`${profiles}/system-${id}-link`).catch(() => null);
        return row ? [{ id, at: Math.floor(row.mtimeMs) }] : [];
      }),
    )
  ).flat();
  const number = target?.split("/").at(-1)?.match(generationPattern)?.[1];
  const created = number ? await lstat(`${profiles}/system-${number}-link`).catch(() => null) : null;
  return {
    recentGenerations,
    generation: number ? Number(number) : null,
    generations: links?.filter((name) => generationPattern.test(name)).length ?? null,
    generationMs: created ? Math.floor(created.mtimeMs) : null,
    profileActive: active && selected ? active === selected : null,
    rebootNeeded: running && configured ? running !== configured : null,
  };
}

async function filesystems(): Promise<NixStats["filesystems"]> {
  const disks: NixStats["filesystems"] = [];
  const seen = new Set<number>();
  for (const path of ["/", "/nix/store", "/home", "/boot"]) {
    const info = await stat(path).catch(() => null);
    if (!info || seen.has(info.dev)) continue;
    const fs = await statfs(path).catch(() => null);
    if (!fs?.blocks) continue;
    seen.add(info.dev);
    disks.push({ path, totalBytes: fs.blocks * fs.bsize, freeBytes: Math.max(0, fs.bavail) * fs.bsize });
  }
  return disks;
}

// Avoid traversing the store, querying Nix for every path, or blocking Pi's
// event loop on SQLite. This optional, read-only aggregate is cached for 15 min.
const storeQuery = `
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('/nix/var/nix/db/db.sqlite', { readOnly: true, timeout: 100 });
  const row = db.prepare('select count(*) as paths, sum(narSize) as bytes from ValidPaths').get();
  db.close();
  console.log(row.paths, row.bytes);
`;
let storeCache: { at: number; data: Promise<Pick<NixStats, "storePaths" | "storeNarBytes">> } | undefined;
function store() {
  if (!storeCache || Date.now() - storeCache.at > 15 * 60_000) {
    const data = probe(process.execPath, "-e", storeQuery).then((output) => {
      const match = output?.match(/^(\d+) (\d+)$/);
      return { storePaths: match ? Number(match[1]) : null, storeNarBytes: match ? Number(match[2]) : null };
    });
    storeCache = { at: Date.now(), data };
  }
  return storeCache.data;
}

async function systemd() {
  const units = jobs.map((job) => job.unit);
  const [bootId, boots, boot, failures, journal] = await Promise.all([
    readFile("/proc/sys/kernel/random/boot_id", "utf8").catch(() => ""),
    probe(
      `${bin}/journalctl`,
      "-q",
      "--no-pager",
      "-n",
      "10",
      "-o",
      "json",
      "--output-fields=_BOOT_ID",
      "_PID=1",
      "MESSAGE_ID=b07a249cd024414a82dd00cd181378ff",
    ),
    probe(`${bin}/systemctl`, "show", "--value", "-p", "FinishTimestampMonotonic"),
    probe(`${bin}/systemctl`, "--no-pager", "--no-legend", "--plain", "list-units", "--state=failed"),
    probe(
      `${bin}/journalctl`,
      "-q",
      "--no-pager",
      "-n",
      "24",
      "-o",
      "json",
      "--output-fields=MESSAGE_ID,UNIT,_BOOT_ID",
      "_PID=1",
      ...units.map((unit) => `UNIT=${unit}.service`),
      `MESSAGE_ID=${started}`,
      `MESSAGE_ID=${failed}`,
      `MESSAGE_ID=${skipped}`,
    ),
  ]);
  const properties = await probe(
    `${bin}/systemctl`,
    "show",
    "--timestamp=unix",
    "-p",
    "Id,LoadState,ActiveState,StateChangeTimestamp,LastTriggerUSecMonotonic,LastTriggerUSec,NextElapseUSecRealtime,Result,ExecMainExitTimestamp,ConditionTimestamp,ConditionResult",
    ...units.flatMap((unit) => [`${unit}.timer`, `${unit}.service`]),
  );
  const failedUnits =
    failures === null
      ? null
      : failures
          .split("\n")
          .map((line) => line.trim().split(/\s+/)[0]!)
          .filter(Boolean);
  const results = maintenance(properties, journal, bootId, failedUnits);
  return {
    typicalBootSec: previousBoots(boots, bootId.trim()),
    bootSec: Number(boot) > 0 ? Number(boot) / 1e6 : null,
    failedUnits: liveFailures(failedUnits, results),
    jobs: results,
  };
}

async function lockPins() {
  const path = "/etc/nixos/flake.lock";
  const file = await lstat(path).catch(() => null);
  if (!file?.isFile() || file.size > 2_000_000) return [];
  return pinnedInputs(await readFile(path, "utf8").catch(() => ""));
}

/** Snapshot of this machine only; no flake evaluation, network fetch, or sudo. */
export async function nixStats(): Promise<NixStats> {
  const [pins, os, version, git, processes, disks, system, generation, sizes] = await Promise.all([
    lockPins(),
    readFile("/run/current-system/nixos-version", "utf8").catch(() => ""),
    probe(`${bin}/nix`, "--version"),
    probe(
      `${bin}/git`,
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-C",
      "/etc/nixos",
      "status",
      "--porcelain=v2",
      "--branch",
      "--ignore-submodules=all",
      "--untracked-files=normal",
    ),
    probe(`${bin}/ps`, "-eo", "user:20=,comm=", "--sort=-pcpu"),
    filesystems(),
    systemd(),
    profile(),
    store(),
  ]);
  const stats = {
    pins,
    at: Date.now(),
    host: hostname(),
    os: `NixOS ${os.trim()}`.trim(),
    kernel: release(),
    uptimeSec: Math.floor(uptime()),
    nixVersion: version?.split(/\s+/).at(-1) || null,
    git: parseGit(git),
    builds: buildUsers(processes),
    filesystems: disks,
    ...system,
    ...generation,
    ...sizes,
  };
  return { ...stats, pinMatches: pinMatches(os, pins), alerts: health(stats) };
}
