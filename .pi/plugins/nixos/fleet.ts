import {
  type Ctx,
  idOf,
  type PiRoamPrincipal,
  type ThingId,
  type WorkspaceId,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { callerKey, Gives, NEW_AGENTS } from "@earendil-works/pi-roam/v1/server";
import { type MachineKeep, placedLocation } from "@earendil-works/pi-roam/v1/server/environments";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import { type FleetReport, REMOTES, type RemoteHost } from "./fleet-types.ts";

// No shell interpolation. The only parameter is an allowlisted positional argument.
const VERIFY = `
export PATH=/run/current-system/sw/bin LC_ALL=C
read -r name < /proc/sys/kernel/hostname
[ "$name" = "$1" ] || exit 41
[ -f /etc/nixos/flake.nix ] || exit 42
printf '%s\\n' "$name"
`;
const SAMPLE =
  VERIFY +
  `
cpu() { awk 'NR==1 {printf "%.0f %.0f\\n", $2+$3+$4+$5+$6+$7+$8+$9, $5+$6; exit}' /proc/stat; }
cpu
sleep 0.4
cpu
awk '{print $1}' /proc/loadavg /proc/uptime
awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {print t, a}' /proc/meminfo
df -B1 --output=size,avail / | tail -n 1
readlink /nix/var/nix/profiles/system || echo unknown
systemctl show --property=NFailedUnits --value --no-pager
`;

class FleetIssue extends Error {}

export function parseSample(host: RemoteHost, output: string, canLaunch: boolean): FleetReport {
  const [name, first, last, load, uptime, memory, disk, profile, failed, ...extra] = output.trim().split("\n");
  if (name !== host) throw new FleetIssue("Hostname mismatch. Check the SSH host in Settings.");
  const bad = new FleetIssue("Incomplete health data. Check Linux metrics and systemd on this host.");
  if (!failed || extra.length) throw bad;
  function value(text: string, integer = true) {
    const n = Number(text);
    if (!/^\d+(?:\.\d+)?$/.test(text) || !Number.isFinite(n) || (integer && !Number.isSafeInteger(n))) throw bad;
    return n;
  }
  function pair(line: string) {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 2) throw bad;
    const total = value(fields[0]),
      free = value(fields[1]);
    if (!total || free > total) throw bad;
    return [total, free];
  }
  const [start, idle] = pair(first),
    [end, idleEnd] = pair(last);
  const elapsed = end - start,
    paused = idleEnd - idle;
  if (elapsed <= 0 || paused < 0 || paused > elapsed) throw bad;
  const [ram, available] = pair(memory),
    [totalDisk, freeDisk] = pair(disk);
  if (!Number.isSafeInteger(ram * 1024)) throw bad;
  const generation = /(?:^|\/)system-(\d+)-link$/.exec(profile);
  return {
    ok: true,
    at: Date.now(),
    canLaunch,
    cpu: 100 * (1 - paused / elapsed),
    load: value(load, false),
    uptime: value(uptime, false),
    totalMemory: ram * 1024,
    availableMemory: available * 1024,
    totalDisk,
    freeDisk,
    generation: generation ? value(generation[1]) : null,
    failed: value(failed),
  };
}

type Request = [
  host: RemoteHost,
  workspace: WorkspaceId,
  principal: PiRoamPrincipal,
  connections: MachineKeep,
  ctx: Ctx<PiRoamPrincipal>,
];

// Resolve afresh per click, just like Pi's machine picker. Never accept a machine id from the page.
async function probe(
  launch: boolean,
  host: RemoteHost,
  workspace: WorkspaceId,
  principal: PiRoamPrincipal,
  connections: MachineKeep,
  ctx: Ctx<PiRoamPrincipal>,
) {
  if (principal.kind !== "person" || !REMOTES.includes(host)) throw new FleetIssue("Invalid remote request.");
  const mine = await ctx.get(Gives, { workspace, callerKey: callerKey(principal) });
  const agents = await ctx.get(Gives, { workspace, callerKey: NEW_AGENTS });
  const rows = Object.entries(mine.answers.value).filter(
    ([, answer]) => answer.kind === SshHost.name && answer.name.toLowerCase().replace(/^[^@\s]+@/, "") === host,
  );
  if (!rows.length) throw new FleetIssue(`In project Settings → Machines, add and test an SSH host named ${host}.`);
  if (rows.length !== 1) throw new FleetIssue(`Multiple SSH hosts match ${host}. Rename the duplicates in Settings.`);
  const [id, answer] = rows[0];
  const machine = idOf(Machine, { thing: id as ThingId, kind: answer.kind, implements: answer.implements });
  if (!machine || !answer.ticks.includes("use")) throw new FleetIssue(`Enable Use on ${host} in this project.`);
  const canLaunch = agents.answers.value[machine]?.ticks.includes("work") === true;
  if (launch && !canLaunch) throw new FleetIssue(`Enable Work here for agents on ${host}.`);

  const budget = withAbortSignal(AbortSignal.timeout(15_000), ctx);
  const remote = await connections.reach(machine, SshHost.name, budget);
  if (remote?.platform !== "posix") throw new FleetIssue("Check that the SSH host is available and runs NixOS.");
  let output = "";
  const result = await remote.env.exec(
    ["/bin/sh", "-eu", "-c", launch ? VERIFY : SAMPLE, "fleet", host],
    {
      cwd: "/",
      timeout: 5000,
      onOutput(text, _, info) {
        if (info.stream === "stdout" && output.length <= 2048) output += text.slice(0, 2049);
      },
    },
    budget,
  );
  if (!result.ok || output.length > 2048)
    throw new FleetIssue("Remote check failed or timed out. Retry or test the SSH connection.");
  if (result.value.exitCode === 41) throw new FleetIssue("Hostname mismatch. Check the SSH host in Settings.");
  if (result.value.exitCode === 42) throw new FleetIssue("Missing /etc/nixos/flake.nix on the remote host.");
  if (result.value.exitCode !== 0)
    throw new FleetIssue("Remote check failed. Verify the NixOS installation and systemd.");
  return { machine, canLaunch, output, budget };
}

function reason(error: unknown) {
  // Don't disclose SSH diagnostics or raw remote command output to dashboard clients.
  return error instanceof FleetIssue
    ? error.message
    : "Unable to reach this machine. Test its SSH connection in Settings.";
}

export async function inspectFleet(...request: Request): Promise<FleetReport> {
  try {
    const { output, canLaunch } = await probe(false, ...request);
    return parseSample(request[0], output, canLaunch);
  } catch (error) {
    return { ok: false, reason: reason(error) };
  }
}

export async function remoteLocation(...request: Request) {
  try {
    const { machine, output, budget } = await probe(true, ...request);
    const [host, workspace, , , ctx] = request;
    if (output.trim() !== host) throw new FleetIssue("Unexpected hostname. Check the SSH host in Settings.");
    return await placedLocation(workspace, { machine, folder: "/etc/nixos" }, ctx, budget);
  } catch (error) {
    throw new Error(reason(error));
  }
}
