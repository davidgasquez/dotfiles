import type { RemoteHost } from "./fleet-types.ts";

export const ACTIONS = ["update", "storage", "health", "performance", "review", "audit"] as const;
export type Action = (typeof ACTIONS)[number];
export type ActionTarget = "helix" | RemoteHost;

export const ACTION_INFO: Record<Action, { title: string; description: string }> = {
  update: {
    title: "Update system",
    description: "Check for changes on main and plan a local rebuild.",
  },
  storage: {
    title: "Optimize storage",
    description: "Find reclaimable space and review cleanup options.",
  },
  health: {
    title: "Health check",
    description: "Check failed units, boot errors and scheduled maintenance.",
  },
  performance: {
    title: "Analyze performance",
    description: "Identify resource pressure and the processes behind it.",
  },
  review: {
    title: "Review configuration",
    description: "Look for deprecated options and configuration drift.",
  },
  audit: {
    title: "Security audit",
    description: "Review local services, permissions and hardening settings.",
  },
};
