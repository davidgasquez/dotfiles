import { fork, type ChildProcess } from "node:child_process";
import { PluginError, type Context } from "@earendil-works/pi-roam/v1";
import type { Results } from "./own.ts";
import { browser } from "./plugin.ts";

export const idleMs = 15 * 60_000;

// One outstanding IPC request. Never resend a command after the transport breaks:
// an action may already have reached Chrome even if its answer didn't reach us.
export class Channel {
  private child?: ChildProcess | undefined;
  private idle?: NodeJS.Timeout | undefined;
  private busy = false;
  private closing: Promise<boolean> | undefined;
  private revision = 0;
  private readonly entry: string;

  constructor(entry: string) { this.entry = entry; }

  get connected() { return this.child?.connected === true; }

  close(): Promise<boolean> {
    this.revision++;
    clearTimeout(this.idle);
    const child = this.child;
    if (!child) return this.closing ?? Promise.resolve(true);
    this.child = undefined;
    // Disconnect IPC first so the helper can discard its own tabs. Bound a
    // hung Playwright call without ever sending a signal to Chrome itself.
    this.closing = new Promise<boolean>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve(child.exitCode === 0);
      const limit = setTimeout(() => { child.kill("SIGKILL"); resolve(false); }, 5000).unref();
      child.once("exit", code => { clearTimeout(limit); resolve(code === 0); });
      if (child.connected) child.disconnect();
    }).finally(() => { this.closing = undefined; });
    return this.closing;
  }

  async call<K extends keyof Results>(op: K, args: object, ctx: Context): Promise<Results[K]> {
    const signal = ctx.abortSignal;
    signal?.throwIfAborted();
    if (this.busy) throw new PluginError(browser.id("busy"), "Chrome is busy. Await each call in order.");
    clearTimeout(this.idle);
    this.busy = true;
    try {
      if (!this.child?.connected) {
        if (this.child || this.closing) {
          const closing = this.child ? this.close() : this.closing;
          const revision = this.revision;
          await closing;
          signal?.throwIfAborted();
          // Pairing or access may have been revoked during cleanup.
          if (revision !== this.revision) throw new PluginError(browser.id("disconnected"), "Chrome disconnected. Connect again.");
        }
        if (op !== "connect") throw new PluginError(browser.id("disconnected"), "Chrome disconnected. Call connect first.");
        const child = fork(this.entry, [], { execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
        // ChildProcess can emit errors even when idle or after IPC has closed.
        child.on("error", () => { if (this.child === child) void this.close(); });
        this.child = child;
      }
      return await this.request<K>(this.child, op, args, signal);
    } catch (error) {
      if (op === "connect" || signal?.aborted || !this.connected) await this.close();
      throw error;
    } finally {
      this.busy = false;
      if (this.child) this.idle = setTimeout(() => this.close(), idleMs).unref();
    }
  }

  private async request<K extends keyof Results>(child: ChildProcess, op: K, args: object, signal?: AbortSignal): Promise<Results[K]> {
    const { promise, resolve, reject } = Promise.withResolvers<Results[K]>();
    const lost = () => {
      if (this.child === child) void this.close();
      reject(new PluginError(browser.id("disconnected"), "Chrome disconnected. Reconnect and verify the page before continuing."));
    };
    const abort = () => reject(signal?.reason);
    const receive = (reply: { error?: string; result: Results[K] }) => {
      if (reply.error) reject(new PluginError(browser.id("driver"), reply.error));
      else resolve(reply.result);
    };
    child.once("disconnect", lost).once("error", lost).once("message", receive);
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(lost, 25_000);
    try {
      child.send({ op, args }, error => { if (error) lost(); });
      return await promise;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.off("disconnect", lost).off("error", lost).off("message", receive);
    }
  }
}
