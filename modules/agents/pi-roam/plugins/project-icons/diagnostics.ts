import type { Context } from "@earendil-works/pi-roam/v1";

// Time each entry point, not the common store: shared updates can fail before the RPC.
export async function trackUpdate<T>(task: "save_personal" | "set_shared", ctx: Context, run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  let success = false;
  try {
    const result = await run();
    success = true;
    return result;
  } finally {
    const outcome = success ? "success" : ctx.abortSignal?.aborted ? "cancelled" : "error";
    process.stderr.write(`david.project-icons: task=${task} outcome=${outcome} ms=${Math.round(performance.now() - start)}\n`);
  }
}
