import assert from "node:assert/strict";
import { test } from "node:test";
import {
  previousBoots,
  pinnedInputs,
  buildUsers,
  failed,
  health,
  maintenance,
  liveFailures,
  skipped,
  pinMatches,
  parseGit,
  started,
} from "../nixstats-parse.ts";

function entry(unit: string, id: string, at: number, boot?: string) {
  return JSON.stringify({
    _BOOT_ID: boot,
    UNIT: `${unit}.service`,
    MESSAGE_ID: id,
    __REALTIME_TIMESTAMP: String(at * 1000),
  });
}

test("last oneshot result survives unloaded service state, in milliseconds", () => {
  const properties = `Id=nix-gc.timer
NextElapseUSecRealtime=@30
LastTriggerUSec=@20

Id=nix-gc.service
ActiveState=inactive
ConditionResult=no
ConditionTimestamp=
Result=success
ExecMainExitTimestamp=`;
  const journal = [entry("nix-gc", failed, 11000), "malformed", entry("nix-gc", started, 21987)].join("\n");
  assert.deepEqual(maintenance(properties, journal)[1], {
    name: "Garbage collection",
    status: "idle",
    lastStatus: "success",
    lastBoot: "unknown",
    lastMs: 21987,
    nextMs: 30000,
  });
  for (const older of [null, entry("nix-gc", started, 11000)]) {
    assert.equal(maintenance(properties, older)[1]?.lastStatus, "unknown");
  }
});

test("a current failure, condition check or active build overrides a stale success", () => {
  const journal = entry("nixos-upgrade", started, 1500);
  const status = (state: string) => maintenance(`Id=nixos-upgrade.service\n${state}`, journal)[0]?.status;
  assert.equal(status("ActiveState=failed"), "failed");
  assert.equal(status("ActiveState=activating"), "running");
  assert.equal(status("ConditionResult=no\nConditionTimestamp=@20"), "unknown");
  assert.equal(maintenance(null, null)[0]?.status, "unknown");
});

test("alerts deduplicate failed oneshots and respect disabled or missing probes", () => {
  const unknown = {
    jobs: maintenance(null, null),
    failedUnits: null,
    rebootNeeded: null,
    profileActive: null,
    filesystems: [],
  };
  assert.deepEqual(health(unknown), []);
  const alerts = health({
    jobs: maintenance(null, entry("nixos-upgrade", failed, 1000)),
    failedUnits: ["nixos-upgrade.service", "audio.service"],
    rebootNeeded: true,
    profileActive: false,
    filesystems: [
      { path: "/", totalBytes: 1000, freeBytes: 50 },
      { path: "/boot", totalBytes: 100, freeBytes: 90 },
    ],
  });
  assert.deepEqual(
    alerts.map((a) => a.key),
    ["upgrade", "failed-units", "disk-root", "reboot", "profile"],
  );
  assert.equal(alerts[1]?.evidence, "audio.service");
});

test("parse tracked, renamed, conflicted and untracked git entries without exposing paths", () => {
  assert.deepEqual(
    parseGit(`# branch.oid abcdef0123456
# branch.head main
# branch.upstream origin/main
# branch.ab +2 -4
1 M. foo
2 R. bar
u UU conflict
? untracked`),
    { branch: "main", commit: "abcdef01", changes: 4, ahead: 2, behind: 4 },
  );
  assert.equal(parseGit(null), null);
  assert.equal(parseGit("# branch.oid (initial)\n# branch.head main"), null);
});

test("report a busy build user once, distinguish unavailable from idle", () => {
  assert.deepEqual(buildUsers("root ps\nnixbld1 rustc\nnixbld1 bash\nnixbld22 make"), [
    "nixbld1 · rustc",
    "nixbld22 · make",
  ]);
  assert.deepEqual(buildUsers("david editor"), []);
  assert.equal(buildUsers(null), null);
});

test("boot median ignores the current boot, malformed journal records, and outliers", () => {
  const boots = [10, 20, 30, 40, 500, 700].map((n, i) =>
    JSON.stringify({ _BOOT_ID: "boot" + i, __MONOTONIC_TIMESTAMP: String(n * 1e6) }),
  );
  assert.equal(previousBoots([...boots, "{bad"].join("\n"), "boot-5"), 30);
  assert.equal(previousBoots(boots.slice(0, 2).join("\n"), "current"), null);
});

test("only expose direct lock pins, not URLs or dependency inputs", () => {
  const lock = JSON.stringify({
    root: "home",
    nodes: {
      home: { inputs: { nixpkgs: "current" } },
      current: { locked: { rev: "ab123456789012", url: "private", lastModified: 12 } },
      other: { locked: { rev: "abcdef0" } },
    },
  });
  assert.deepEqual(pinnedInputs(lock), [{ name: "nixpkgs", revision: "ab1234567890", at: 12000 }]);
  assert.deepEqual(pinnedInputs("invalid"), []);
});

function upgrade(fields: string, journal: string | null, trigger = 0, failures: string[] | null = null) {
  const properties = `Id=nixos-upgrade.timer\nLastTriggerUSec=@${trigger}\nNextElapseUSecRealtime=@500\n\nId=nixos-upgrade.service\n${fields}`;
  return maintenance(properties, journal, "cur-rent\n", failures);
}
function snapshot(jobs: ReturnType<typeof maintenance>, failedUnits: string[] | null = null) {
  return health({ jobs, failedUnits, filesystems: [], profileActive: true, rebootNeeded: false });
}

test("prior-boot failure is history only, including after a same-boot reset", () => {
  for (const [boot, expected] of [
    ["old", "previous"],
    ["current", "current"],
    [undefined, "unknown"],
  ]) {
    const jobs = upgrade(
      "ActiveState=inactive\nConditionResult=no\nResult=success",
      entry("nixos-upgrade", failed, 19999, boot),
      16,
    );
    assert.deepEqual(jobs[0], {
      name: "NixOS upgrade",
      status: "idle",
      lastStatus: "failed",
      lastMs: 19999,
      lastBoot: expected,
      nextMs: 500000,
    });
    assert.deepEqual(snapshot(jobs, []), []);
    assert.deepEqual(snapshot(jobs), []);
  }
});

test("idle timer retry with no outcome makes older success or failure unknown; condition skips remain visible", () => {
  for (const outcome of [started, failed]) {
    const old = entry("nixos-upgrade", outcome, 10000, "old");
    const retry = upgrade("ActiveState=inactive\nResult=success", old, 20)[0]!;
    assert.equal(retry.lastStatus, "unknown");
    assert.equal(retry.lastMs, 20000);
    const bypass = upgrade(
      "ActiveState=inactive\nConditionResult=no\nConditionTimestamp=@20\nExecMainExitTimestamp=@10\nResult=success",
      old,
      20,
    )[0]!;
    assert.equal(bypass.lastStatus, "skipped");
    assert.equal(bypass.lastBoot, "current");
    const done = upgrade("ActiveState=inactive\nResult=success\nExecMainExitTimestamp=@42", old, 20)[0]!;
    assert.equal(done.lastStatus, "success");
    assert.equal(done.lastMs, 42000);
  }
  assert.equal(
    upgrade("ActiveState=inactive", entry("nixos-upgrade", skipped, 11000, "current"))[0]?.lastStatus,
    "skipped",
  );
});

test("latest service state reconciles races with failed-unit listing, without retiming previous runs", () => {
  const old = entry("nixos-upgrade", failed, 10000, "old");
  const previousList = ["nixos-upgrade.service", "other.service"];
  const running = upgrade("ActiveState=activating\nConditionTimestamp=@50", old, 50, previousList);
  assert.deepEqual(liveFailures(previousList, running), ["other.service"]);
  assert.equal(running[0]?.lastMs, 10000);
  assert.equal(running[0]?.lastStatus, "failed");
  assert.equal(running[0]?.status, "running");
  assert.deepEqual(
    snapshot(running, previousList).map((a) => a.evidence),
    ["other.service"],
  );
  const fresh = upgrade("ActiveState=failed\nStateChangeTimestamp=@55", old, 50, []);
  assert.equal(fresh[0]?.lastBoot, "current");
  assert.equal(fresh[0]?.lastStatus, "failed");
  assert.deepEqual(liveFailures([], fresh), ["nixos-upgrade.service"]);
  assert.deepEqual(
    snapshot(fresh, []).map((a) => a.key),
    ["upgrade"],
  );
  assert.deepEqual(
    snapshot(fresh, null).map((a) => a.key),
    ["upgrade"],
  );
});

test("missing probes and malformed journal data cannot fabricate live failures", () => {
  const journal = [
    entry("nixos-upgrade", started, 22000, "current"),
    entry("nixos-upgrade", failed, 19000, "current"),
    entry("nixos-upgrade", failed, 30000, "old"),
    "not-json",
    entry("nixos-upgrade", failed, NaN),
  ].join("\n");
  const jobs = maintenance(null, journal, "current");
  assert.equal(jobs[0]?.status, "unknown");
  assert.equal(jobs[0]?.lastStatus, "success");
  assert.equal(liveFailures(null, jobs), null);
  assert.deepEqual(snapshot(jobs, null), []);
  const list = ["nix-gc.service"];
  const fallback = maintenance(null, null, "", list);
  assert.equal(fallback[1]?.status, "failed");
  assert.deepEqual(
    snapshot(fallback, list).map((a) => a.key),
    ["gc"],
  );
});

test("pin mismatch is informational; ambiguous version suffixes are not compared", () => {
  const pins = [{ name: "nixpkgs", revision: "1234567abcde", at: null }];
  assert.equal(pinMatches("27.05.20261215.1234567", pins), true);
  assert.equal(pinMatches("27.05.20261215.7654321", pins), false);
  assert.equal(pinMatches("27.05.20261215", pins), null);
  assert.equal(pinMatches("27.05.20261215.7654321", []), null);
});

test("disk warnings need both low absolute and relative free space", () => {
  const GiB = 1024 ** 3;
  const filesystems = [
    { path: "/", totalBytes: 1000 * GiB, freeBytes: 7 * GiB },
    { path: "/boot", totalBytes: 2 * GiB, freeBytes: 0.15 * GiB },
    { path: "/home", totalBytes: 10 * GiB, freeBytes: 2 * GiB },
  ];
  const current = () => health({ jobs: [], failedUnits: [], profileActive: true, rebootNeeded: false, filesystems });
  assert.deepEqual(current(), []);
  filesystems[0]!.freeBytes = 2 * GiB;
  filesystems[1]!.freeBytes = 0.01 * GiB;
  assert.deepEqual(
    current().map((a) => a.key),
    ["disk-root", "disk-boot"],
  );
});

test("a fresh trigger supersedes a stale service result, but persisted timers do not mask manual reruns", () => {
  const service = "Id=nix-gc.service\nActiveState=inactive\nExecMainExitTimestamp=@20\nResult=success";
  const timer = "Id=nix-gc.timer\nLastTriggerUSec=@30";
  const first = maintenance(`${service}\n\n${timer}`, null)[1]!;
  assert.equal(first.lastStatus, "unknown");
  assert.equal(first.lastMs, 30000);
  const second = maintenance(`${service}\n\n${timer}\nLastTriggerUSecMonotonic=0`, null)[1]!;
  assert.equal(second.lastStatus, "success");
  assert.equal(second.lastMs, 20000);
  assert.equal(second.lastBoot, "current");
});
