import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { Reading } from "./plugin.ts";

type Source = "codex" | "antigravity";
type Windows = Reading["windows"];
const timeout = 20_000;

function percent(value: number) {
  return Math.round(Math.max(0, Math.min(100, value)));
}

// Primary and secondary are positions, not durations. Ignore model-specific allowances.
type CodexWindow = { usedPercent: number; resetsAt?: number | null; windowDurationMins?: number | null };
type Snapshot = { limitId?: string | null; primary?: CodexWindow | null; secondary?: CodexWindow | null };
function duration(mins: number | null | undefined) {
  if (!mins || !Number.isSafeInteger(mins) || mins < 0) return null;
  if (mins === 7 * 24 * 60) return "Weekly";
  if (mins === 30 * 24 * 60) return "Monthly";
  return mins % 60 ? `${mins}m` : `${mins / 60}h`;
}

export function codexWindows(result: { rateLimits?: Snapshot; rateLimitsByLimitId?: { codex?: Snapshot } }) {
  const limits = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
  const windows: Windows = [];
  if (!limits || (limits.limitId && limits.limitId !== "codex")) return windows;
  for (const key of ["primary", "secondary"] as const) {
    const window = limits[key];
    if (!window || !Number.isFinite(window.usedPercent)) continue;
    const name = duration(window.windowDurationMins) ?? (key === "primary" ? "Primary" : "Secondary");
    const timestamp = typeof window.resetsAt === "number" ? new Date(window.resetsAt * 1000).getTime() : 0;
    windows.push({ name, left: percent(100 - window.usedPercent), reset: timestamp > 0 ? timestamp : null });
  }
  return windows;
}

type Bucket = { id: string; window: string; remaining_fraction?: number; reset_time?: string };
type Group = { name?: string; buckets?: Bucket[] };
export function antigravityWindows(output: { status: string; command?: { data?: { groups?: Group[] } } }) {
  const windows: Windows = [];
  if (output.status !== "SUCCESS") return windows;
  for (const group of output.command?.data?.groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      const fraction = bucket.remaining_fraction;
      if (typeof fraction !== "number" || !Number.isFinite(fraction)) continue;
      const family = bucket.id.startsWith("gemini-") || /^Gemini\b/i.test(group.name ?? "") ? "Gemini"
        : bucket.id.startsWith("3p-") || /^Claude\b/i.test(group.name ?? "") ? "Claude/GPT" : "Antigravity";
      const period = bucket.window === "weekly" ? "Weekly" : bucket.window === "5h" ? "5h" : "Quota";
      // Untouched buckets report the Unix epoch, not an actual reset time.
      const timestamp = Date.parse(bucket.reset_time ?? "");
      windows.push({ name: `${family} · ${period}`, left: percent(fraction * 100), reset: timestamp > 0 ? timestamp : null });
    }
  }
  return windows;
}

async function codex() {
  const child = spawn("codex", ["app-server"], {
    cwd: homedir(), stdio: ["pipe", "pipe", "ignore"], timeout, killSignal: "SIGKILL",
  });
  const lines = createInterface({ input: child.stdout });
  const { promise, resolve, reject } = Promise.withResolvers<Windows>();
  child.on("error", reject);
  child.stdin.on("error", reject);
  lines.on("error", reject);
  child.once("close", () => resolve([]));
  function send(frame: object) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  }
  lines.on("line", line => {
    try {
      const frame = JSON.parse(line);
      if (frame.method) return;
      if (frame.error) return resolve([]);
      if (frame.id === 1) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "account/rateLimits/read", params: null });
      } else if (frame.id === 2) resolve(codexWindows(frame.result));
    } catch (error) { reject(error); }
  });
  try {
    const clientInfo = { name: "pi_roam_usage", title: "Pi Roam", version: "0.1.0" };
    send({ id: 1, method: "initialize", params: { clientInfo } });
    return await promise;
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

async function antigravity() {
  const { stdout } = await promisify(execFile)("agy", ["usage", "--json"], {
    cwd: homedir(), timeout, killSignal: "SIGKILL",
  });
  return antigravityWindows(JSON.parse(stdout));
}

export function makeLimits() {
  const cache = new Map<Source, { reading: Reading; expires: number }>();
  const pending = new Map<Source, Promise<Reading>>();
  function read(source: Source, refresh: boolean): Promise<Reading> {
    const active = pending.get(source);
    if (active) return active;
    const cached = cache.get(source);
    if (!refresh && cached && Date.now() < cached.expires) return Promise.resolve(cached.reading);
    // Never forward CLI diagnostics, account metadata or sign-in prompts.
    const task = source === "codex" ? "refresh_codex_limits" : "refresh_antigravity_limits";
    const started = performance.now();
    const request = (source === "codex" ? codex() : antigravity()).catch(() => []).then(windows => {
      const checked = Date.now();
      const reading = !windows.length && cached?.reading.windows.length
        ? { ...cached.reading, unavailable: true }
        : { checked, windows, unavailable: !windows.length };
      cache.set(source, { reading, expires: checked + 5 * 60_000 });
      pending.delete(source);
      const outcome = reading.unavailable ? "error" : "success";
      process.stderr.write(`david.usage: task=${task} outcome=${outcome} ms=${Math.round(performance.now() - started)}\n`);
      return reading;
    });
    pending.set(source, request);
    return request;
  }
  read.cached = (source: Source) => cache.get(source)?.reading ?? null;
  return read;
}
