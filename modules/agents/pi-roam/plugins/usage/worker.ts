import { contribute, defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { UsageDoc, type UsageState, WorkerBusy, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Feed, type Line, usage } from "./plugin.ts";

// Durable sums the main conversation and its subagents. A model ID can itself contain a slash.
export function linesOf({ models }: UsageState): Line[] {
  return Object.entries(models).map(([key, { input, output, cacheRead, cacheWrite, cost }]) => {
    const slash = key.indexOf("/");
    return { provider: key.slice(0, slash), model: key.slice(slash + 1), input, output, cacheRead, cacheWrite, cost: cost.total };
  });
}

export default defineFacet(host => {
  contribute(host, usage.id("observer"), self => {
    const harness = self.registry(SessionHarness);
    const runtime = self.registry(WorkerRuntime);
    const busy = self.writable(0);
    self.contribute(WorkerBusy, busy);
    self.onLive(async ctx => {
      const feed = runtime.value.host.hold(Feed, {}, ctx);
      let observer: { detach(): void } | undefined;
      let dirty = false;
      // A commit only signals a change. Serialize snapshots so a slow report can't overtake a later one.
      async function flush() {
        dirty = true;
        if (busy.value) return;
        busy.set(1);
        try {
          while (dirty && !ctx.abortSignal?.aborted) {
            dirty = false;
            const open = harness.value;
            if (!open || open.closing) return;
            const lines = linesOf(await open.durable.usage(ctx));
            await feed.report({ lines }, ctx);
          }
        } catch {
          // Cumulative counters catch up on the next change or worker start.
          if (!ctx.abortSignal?.aborted) reportError("david.usage: task=report_totals outcome=error", "report failed", ctx);
        } finally { busy.set(0); }
      }
      function attach() {
        observer?.detach();
        observer = harness.value?.durable.observeCommits({
          advance({ changes }) {
            if (changes.some(c => c.type === "document" && c.record.kind === UsageDoc.definition.kind)) void flush();
          },
          end() {},
        });
        if (observer) void flush();
      }
      const watch = await harness.watch(ctx);
      watch.start(async () => attach());
      attach();
      ctx.abortSignal?.addEventListener("abort", () => {
        observer?.detach();
        void watch.stop();
        feed.release();
      }, { once: true });
    });
  });
});
