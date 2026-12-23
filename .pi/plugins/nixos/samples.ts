import { createMonitor } from "./metrics.ts";
import { nixStats } from "./nixstats.ts";

// One sampler for this Pi, shared by every tab. Coalesce concurrent calls and throttle even manual refreshes.
export function cached<T extends { at: number }>(collect: () => Promise<T>, ttl: number) {
  let saved: T | null = null;
  let pending: Promise<T> | undefined;
  return async (refresh: boolean) => {
    if (pending) return pending;
    const age = saved ? Date.now() - saved.at : -1;
    if (saved && age >= 0 && age < (refresh ? 2_000 : ttl)) return saved;
    pending = collect().finally(() => {
      pending = undefined;
    });
    return (saved = await pending);
  };
}

export function sampler() {
  const monitor = createMonitor();
  const metrics = cached(() => monitor.sample(), 4_500);
  const stats = cached(nixStats, 14_500);
  return async (refresh = false) => {
    const [fast, slow] = await Promise.allSettled([metrics(refresh), stats(refresh)]);
    return {
      metrics: fast.status === "fulfilled" ? fast.value : null,
      stats: slow.status === "fulfilled" ? slow.value : null,
    };
  };
}
