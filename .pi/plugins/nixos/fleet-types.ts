import { bool, int, lit, nullable, num, obj, oneOf, type Static, str, union } from "@earendil-works/pi-roam/v1";

export const REMOTES = ["zephyr", "tau"] as const;
export const RemoteHost = oneOf(...REMOTES);
export type RemoteHost = Static<typeof RemoteHost>;

export const FleetReport = union([
  obj({ ok: lit(false), reason: str() }),
  obj({
    ok: lit(true),
    at: int(),
    canLaunch: bool(),
    cpu: num(),
    load: num(),
    uptime: num(),
    totalMemory: int(),
    availableMemory: int(),
    totalDisk: int(),
    freeDisk: int(),
    generation: nullable(int()),
    failed: int(),
  }),
]);
export type FleetReport = Static<typeof FleetReport>;
