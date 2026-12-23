import assert from "node:assert/strict";
import { it } from "node:test";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Gives, NEW_AGENTS } from "@earendil-works/pi-roam/v1/server";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import { inspectFleet, parseSample, remoteLocation } from "../fleet.ts";
import { PROJECT } from "../scope.ts";

const sample = `tau
1000 700
1100 775
0.12
87532.11
8192000 4096000
   153600000000 23450000000
system-318-link
2
`;

it("reports CPU deltas, available memory, root space, system profile and unit failures", () => {
  const result = parseSample("tau", sample, true);
  assert.ok(result.ok);
  assert.deepEqual(result, {
    ok: true,
    at: result.at,
    canLaunch: true,
    cpu: 25,
    load: 0.12,
    uptime: 87532.11,
    totalMemory: 8192000 * 1024,
    availableMemory: 4096000 * 1024,
    totalDisk: 153600000000,
    freeDisk: 23450000000,
    generation: 318,
    failed: 2,
  });
});

it("rejects wrong or incomplete samples rather than reporting false good health", () => {
  assert.throws(() => parseSample("zephyr", sample, true), /Hostname mismatch/);
  for (const data of [
    sample.replace("1100", "1000"),
    sample.replace("0.12", "NaN"),
    sample.replace("8192000", "100"),
    sample.slice(0, -2),
    sample + "extra",
  ]) {
    assert.throws(() => parseSample("tau", data, true), /Incomplete/);
  }
});

type Request = Parameters<typeof inspectFleet>;
const row = { name: "david@Tau", kind: SshHost.name, implements: Machine.name, ticks: ["use"] };
function fixture(rows: Record<string, unknown>, work = true, output = sample) {
  let connections = 0;
  const ctx = {
    async get(contract: unknown, params: { callerKey: string }) {
      if (contract !== Gives) return { place: async ({ path }: { path: string }) => path };
      const agents = work ? { ssh: { ticks: ["work"] } } : {};
      return { answers: { value: params.callerKey === NEW_AGENTS ? agents : rows } };
    },
  };
  const keep = {
    async reach(id: string, kind: string) {
      connections++;
      assert.equal(id, "ssh");
      assert.equal(kind, SshHost.name);
      return {
        platform: "posix",
        env: {
          async exec(args: string[], opts: { timeout: number; onOutput: (...args: unknown[]) => void }) {
            assert.equal(args.at(-1), "tau");
            assert.equal(opts.timeout, 5000);
            opts.onOutput(output, null, { stream: "stdout" });
            return { ok: true, value: { exitCode: 0 } };
          },
        },
      };
    },
  };
  const request = ["tau", PROJECT, { kind: "person", person: "owner", name: "David" }, keep, ctx] as unknown as Request;
  return { request, connections: () => connections };
}

it("makes no connection for missing, ambiguous, non-SSH, wrong or read-only entries", async () => {
  for (const rows of [
    {},
    { ssh: row, other: row },
    { ssh: { ...row, kind: "other" } },
    { ssh: { ...row, name: "tau-other" } },
    { ssh: { ...row, ticks: ["read"] } },
  ]) {
    const test = fixture(rows);
    const result = await inspectFleet(...test.request);
    assert.ok(!result.ok && result.reason.includes("tau"));
    assert.equal(test.connections(), 0);
  }
});

it("checks Work separately and verifies hostname again before providing a location", async () => {
  const test = fixture({ ssh: row }, false);
  await assert.rejects(remoteLocation(...test.request), /Work here/);
  assert.equal(test.connections(), 0);
  const result = await inspectFleet(...test.request);
  assert.ok(result.ok && !result.canLaunch);
  await assert.rejects(remoteLocation(...fixture({ ssh: row }, true, "helix\n").request), /hostname/);
  assert.deepEqual(await remoteLocation(...fixture({ ssh: row }, true, "tau\n").request), {
    machine: "ssh",
    folder: "/etc/nixos",
  });
});
