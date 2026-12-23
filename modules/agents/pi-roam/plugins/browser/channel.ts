import { fork, type ChildProcess } from "node:child_process";
import { invalid, type Context } from "@earendil-works/pi-roam/v1";
import type { Results } from "./own.ts";

const idleMs = 15 * 60_000;

// One outstanding IPC request. Never resend a command after the transport breaks:
// an action may already have reached Chrome even if its answer didn't reach us.
export class Channel {
  private child?: ChildProcess | undefined;
  private idle?: NodeJS.Timeout | undefined;
  private busy = false;
  private closing = Promise.resolve(true);
  private readonly entry: string;

  constructor(entry: string) { this.entry = entry; }

  get connected() { return this.child?.connected === true; }

  close(): Promise<boolean> {
    clearTimeout(this.idle);
    const child = this.child;
    if (!child) return this.closing;
    this.child = undefined;
    // Disconnect IPC first so the helper can discard its own tabs. Bound a
    // hung Playwright call without ever sending a signal to Chrome itself.
    this.closing = new Promise<boolean>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve(false);
      const limit = setTimeout(() => { child.kill("SIGKILL"); resolve(false); }, 5000).unref();
      child.once("exit", code => { clearTimeout(limit); resolve(code === 0); });
      if (child.connected) child.disconnect();
    });
    return this.closing;
  }

  async call<K extends keyof Results>(op: K, args: object, ctx: Context): Promise<Results[K]> {
    const signal = ctx.abortSignal;
    signal?.throwIfAborted();
    if (this.busy) throw invalid("args", "Chrome is busy. Await each call in order.");
    clearTimeout(this.idle);
    if (!this.child?.connected) {
      if (op !== "connect") throw invalid("args", "Chrome disconnected. Call connect first.");
      this.child = fork(this.entry, [], { execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
    }
    const child = this.child;
    this.busy = true;
    const { promise, resolve, reject } = Promise.withResolvers<Results[K]>();
    const lost = () => reject(invalid("args", "Chrome disconnected. Reconnect and verify the page before continuing."));
    const abort = () => reject(signal?.reason);
    const receive = (reply: { error?: string; result: Results[K] }) => {
      if (reply.error) reject(invalid("args", reply.error));
      else resolve(reply.result);
    };
    child.once("disconnect", lost).once("error", lost).once("message", receive);
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => { this.close(); lost(); }, 25_000);
    try {
      child.send({ op, args }, error => { if (error) lost(); });
      return await promise;
    } catch (error) {
      if (op === "connect" || signal?.aborted || !child.connected) this.close();
      throw error;
    } finally {
      this.busy = false;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.off("disconnect", lost).off("error", lost).off("message", receive);
      if (this.child) this.idle = setTimeout(() => this.close(), idleMs).unref();
    }
  }
}
