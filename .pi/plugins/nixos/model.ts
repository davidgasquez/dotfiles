import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Action } from "./actions-types.ts";
import type { Metrics } from "./metrics-types.ts";
import type { NixStats } from "./nixstats-types.ts";
import type { Recommendation } from "./inbox-types.ts";

export interface Run {
  target?: "helix" | "zephyr" | "tau";
  id: string;
  session?: SessionId;
  action: Action;
  started: number;
  status: "starting" | "running" | "idle" | "failed" | "unavailable";
  recommendation?: string;
  error?: string;
}
export interface Snapshot {
  bootMs: number;
  metrics: Metrics | null;
  stats: NixStats | null;
  recommendations: Recommendation[];
  runs: Run[];
}
export interface DashboardProps extends Snapshot {
  fleet?: import("react").ReactNode;
  busy: boolean;
  refreshing: boolean;
  received: boolean;
  error: string | null;
  refresh(): void;
  open(session: SessionId): void;
  start(action: Action, detail?: string, recommendationId?: string): void;
  change(id: string, status: "accepted" | "dismissed" | "resolved" | "snoozed" | "suggested"): void;
}
