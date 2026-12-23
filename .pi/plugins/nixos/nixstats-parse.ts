import type { MaintenanceJob, NixStats } from "./nixstats-types.ts";

export const jobs = [
  { unit: "nixos-upgrade", key: "upgrade", name: "NixOS upgrade" },
  { unit: "nix-gc", key: "gc", name: "Garbage collection" },
  { unit: "nix-optimise", key: "optimise", name: "Store optimisation" },
];

// SD_MESSAGE_UNIT_STARTED, _FAILED and _SKIPPED are start job outcomes,
// never live state. For these oneshots "started" means completed successfully.
export const started = "39f53479d3a045ac8e11786248231fbf";
export const failed = "be02cf6855d2428ba40df7e9d022f03d";
export const skipped = "0e4284a0caca4bfc81c0bb6786972673";

type LastRun = Pick<MaintenanceJob, "lastStatus" | "lastMs" | "lastBoot">;
type Fields = Record<string, string>;
const unknownRun: LastRun = { lastStatus: "unknown", lastMs: null, lastBoot: "unknown" };

function unix(value?: string) {
  const ms = value && /^@\d+$/.test(value) ? Number(value.slice(1)) * 1000 : 0;
  return ms > 0 && Number.isSafeInteger(ms) ? ms : null;
}

function journalHistory(journal: string | null, boot: string) {
  const current = boot.trim().replaceAll("-", "");
  const history = new Map<string, LastRun>();
  for (const line of journal?.split("\n") ?? []) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      const lastMs = Math.floor(Number(entry.__REALTIME_TIMESTAMP) / 1000);
      if (!Number.isSafeInteger(lastMs) || lastMs <= 0 || ![started, failed, skipped].includes(entry.MESSAGE_ID))
        continue;
      const id = typeof entry._BOOT_ID === "string" ? entry._BOOT_ID.replaceAll("-", "") : "";
      const lastBoot = !current || !id ? "unknown" : id === current ? "current" : "previous";
      const lastStatus = entry.MESSAGE_ID === started ? "success" : entry.MESSAGE_ID === failed ? "failed" : "skipped";
      // journalctl -n returns records in chronological order. Ignore stale
      // records from older boots even if the wall clock moved backwards.
      const prior = history.get(entry.UNIT);
      if (prior?.lastBoot === "current" && lastBoot === "previous") continue;
      if (prior?.lastBoot === lastBoot && prior.lastMs! > lastMs) continue;
      history.set(entry.UNIT, { lastMs, lastStatus, lastBoot });
    } catch {
      /* An incomplete journal entry should not hide live status. */
    }
  }
  return history;
}

function liveState(service: Fields | undefined): MaintenanceJob["status"] {
  if (service?.LoadState === "not-found") return "unknown";
  switch (service?.ActiveState) {
    case "activating":
    case "active":
    case "deactivating":
    case "reloading":
      return "running";
    case "failed":
      return "failed";
    case "inactive":
      return "idle";
    default:
      return "unknown";
  }
}

function lastRun(
  service: Fields | undefined,
  timer: Fields | undefined,
  status: MaintenanceJob["status"],
  record: LastRun,
): LastRun {
  // The timer already fired for an in-flight retry. Don't associate the old
  // outcome with its start time, or count that trigger as a completed run.
  if (status === "running") return record;
  const checked = unix(service?.ConditionTimestamp);
  const finished = unix(service?.ExecMainExitTimestamp);
  const triggered = unix(timer?.LastTriggerUSec);
  const failedAt = status === "failed" ? unix(service?.StateChangeTimestamp) : null;
  // LastTriggerUSec can persist across boots. Only service timestamps or a
  // positive monotonic trigger are evidence of a current-boot invocation.
  const currentTrigger = Number(timer?.LastTriggerUSecMonotonic) > 0;
  const latest = Math.max(checked ?? 0, finished ?? 0, failedAt ?? 0, currentTrigger ? (triggered ?? 0) : 0);
  const persisted = timer?.LastTriggerUSecMonotonic === "0";
  const lastMs = persisted && latest ? latest : Math.max(latest, triggered ?? 0);
  if (!lastMs) return record;
  // Prefer a completed event, unless a newer attempt supersedes it. The
  // manager reports whole seconds while journal timestamps include fractions.
  const lastBoot = lastMs === latest ? "current" : persisted ? "previous" : "unknown";
  if (record.lastMs && record.lastMs >= lastMs && !(lastBoot === "current" && record.lastBoot === "previous"))
    return record;
  let lastStatus: LastRun["lastStatus"] = "unknown";
  if (lastMs === failedAt) lastStatus = "failed";
  else if (
    (checked === lastMs && service?.ConditionResult === "no") ||
    (lastMs === latest && service?.Result === "exec-condition")
  )
    lastStatus = "skipped";
  else if (finished === lastMs && status === "idle" && service?.Result === "success") lastStatus = "success";
  return { lastBoot, lastMs, lastStatus };
}

export function maintenance(
  properties: string | null,
  journal: string | null,
  boot = "",
  failures: string[] | null = null,
): MaintenanceJob[] {
  const units = new Map<string, Fields>();
  for (const block of properties?.split(/\n\n+/) ?? []) {
    const fields = Object.fromEntries(block.split("\n").map((line) => line.split("=", 2)));
    if (fields.Id) units.set(fields.Id, fields);
  }
  const history = journalHistory(journal, boot);
  return jobs.map(({ unit, name }) => {
    const id = `${unit}.service`;
    const timer = units.get(`${unit}.timer`);
    const service = units.get(id);
    const state = liveState(service);
    const status = state === "unknown" && failures?.includes(id) ? "failed" : state;
    return {
      name,
      status,
      ...lastRun(service, timer, status, history.get(id) ?? unknownRun),
      nextMs: unix(timer?.NextElapseUSecRealtime),
    };
  });
}

// systemctl show runs after list-units. Reconcile retries and resets that
// occurred between probes, keeping the complete list unknown if it failed.
export function liveFailures(failures: string[] | null, maintenance: MaintenanceJob[]) {
  if (!failures) return null;
  const result = new Set(failures);
  for (const { name, unit } of jobs) {
    const state = maintenance.find((job) => job.name === name)?.status;
    if (state === "failed") result.add(`${unit}.service`);
    else if (state === "idle" || state === "running") result.delete(`${unit}.service`);
  }
  return [...result];
}

export function parseGit(output: string | null): NixStats["git"] {
  const oid = output?.match(/^# branch\.oid ([a-f0-9]+)/m)?.[1];
  const branch = output?.match(/^# branch\.head (.+)$/m)?.[1];
  if (!output || !oid || !branch) return null;
  const divergence = output.match(/^# branch\.ab \+(\d+) -(\d+)/m);
  return {
    branch,
    commit: oid.slice(0, 8),
    changes: output.match(/^[12u?] /gm)?.length ?? 0,
    ahead: Number(divergence?.[1] ?? 0),
    behind: Number(divergence?.[2] ?? 0),
  };
}

/** Each sandboxed build has its own nixbld user. Show the busiest command,
 * not the possibly sensitive command line or each of its child processes. */
export function buildUsers(output: string | null): string[] | null {
  if (output === null) return null;
  const users = new Map<string, string>();
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(nixbld\d+)\s+(.+)$/);
    if (match && !users.has(match[1]!)) users.set(match[1]!, match[2]!);
  }
  return Array.from(users, ([user, command]) => `${user} · ${command}`);
}

export function health(
  stats: Pick<NixStats, "jobs" | "failedUnits" | "filesystems" | "rebootNeeded" | "profileActive">,
): NixStats["alerts"] {
  const alerts: NixStats["alerts"] = [];
  const failedUnits = new Set(liveFailures(stats.failedUnits ?? [], stats.jobs));
  for (const { unit, key, name } of jobs) {
    const service = `${unit}.service`;
    if (failedUnits.delete(service)) {
      alerts.push({ key, title: `${name} failed`, evidence: `systemd reports ${service} in the failed state.` });
    }
  }
  if (failedUnits.size)
    alerts.push({
      key: "failed-units",
      title: "Investigate failed systemd units",
      evidence: [...failedUnits].slice(0, 10).join(", "),
    });
  for (const { path, totalBytes, freeBytes } of stats.filesystems) {
    // Require both a small free fraction and little absolute headroom.
    // /boot is small by design, so do not apply a desktop-sized threshold.
    const cap = path === "/boot" ? 128 * 1024 ** 2 : 5 * 1024 ** 3;
    if (totalBytes > 0 && freeBytes >= 0 && freeBytes < Math.min(totalBytes * 0.1, cap))
      alerts.push({
        key: `disk-${path.split("/").at(-1) || "root"}`,
        title: `Low disk space on ${path}`,
        evidence: `${(freeBytes / 1024 ** 3).toFixed(2)} GiB available (${Math.round((100 * freeBytes) / totalBytes)}%).`,
      });
  }
  if (stats.rebootNeeded)
    alerts.push({
      key: "reboot",
      title: "Reboot recommended",
      evidence: "The active configuration has a different kernel than the booted system.",
    });
  if (stats.profileActive === false)
    alerts.push({
      key: "profile",
      title: "System profile differs from active system",
      evidence: "The system profile and /run/current-system point to different store paths.",
    });
  return alerts;
}

// A boot record's monotonic clock includes kernel + initrd + userspace, just like
// FinishTimestampMonotonic. Compare to previous boots, excluding this one.
export function previousBoots(journal: string | null, boot: string) {
  const values: number[] = [];
  if (!boot) return null;
  for (const line of journal?.split("\n") ?? []) {
    try {
      const row = JSON.parse(line);
      const at = Number(row.__MONOTONIC_TIMESTAMP);
      if (row._BOOT_ID && row._BOOT_ID !== boot.replaceAll("-", "") && at > 0 && Number.isFinite(at))
        values.push(at / 1e6);
    } catch {
      /* malformed journal row */
    }
  }
  if (values.length < 3) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return (values[mid]! + values[values.length - 1 - mid]!) / 2;
}

export function pinnedInputs(lock: string): NixStats["pins"] {
  try {
    const { nodes, root } = JSON.parse(lock);
    return Object.entries(nodes[root].inputs)
      .slice(0, 40)
      .flatMap(([name, ref]) => {
        if (typeof ref !== "string") return [];
        const pin = nodes[ref]?.locked;
        if (!pin || !/^[0-9a-f]{7,64}$/.test(pin.rev)) return [];
        return [
          {
            name: name.slice(0, 80),
            revision: String(pin.rev).slice(0, 12),
            at: Number.isSafeInteger(pin.lastModified) && pin.lastModified > 0 ? pin.lastModified * 1000 : null,
          },
        ];
      });
  } catch {
    return [];
  }
}

// An unapplied lock update is normal between checkout and activation. Compare
// only an unambiguous nixpkgs suffix, and report it as information, not a fault.
export function pinMatches(version: string, pins: NixStats["pins"]) {
  const running = version.trim().match(/^\d+\.\d+\.\d{8}\.([a-f0-9]{7,12})$/)?.[1];
  const locked = pins.find((pin) => pin.name === "nixpkgs")?.revision;
  return running && locked && locked.length >= running.length ? locked.startsWith(running) : null;
}
