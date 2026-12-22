// A scope is the viewer's live Files access, not a path or a machine id.
// Never retain a ticket or keep an access object alive for the cache.
type Cached = { blob: Blob; path: string; modified: number; expires: number };
type Pending = { abort: AbortController; users: number; promise: Promise<Blob | null> };
export type Stamp = {path: string; size: number; modified: number};

export class PreviewPool {
  private scopes = new WeakMap<object, number>();
  private next = 0;
  private pending = new Map<string, Pending>();
  private cached = new Map<string, Cached>();
  private bytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private limit: number;
  private ttl: number;

  constructor(limit = 32 * 1024 * 1024, ttl = 30_000) {
    this.limit = limit;
    this.ttl = ttl;
  }
  key(scope: object, path: string) {
    let id = this.scopes.get(scope);
    if (!id) { id = ++this.next; this.scopes.set(scope, id); }
    return `${id}:${path}`;
  }
  drop(key: string) {
    const old = this.cached.get(key);
    if (old) { this.cached.delete(key); this.bytes -= old.blob.size; }
  }
  private trim() {
    clearTimeout(this.timer);
    const now = performance.now();
    let next = Infinity;
    for (const [key, item] of this.cached) {
      if (item.expires <= now || this.bytes > this.limit || this.cached.size > 48) this.drop(key);
      else next = Math.min(next, item.expires);
    }
    if (next !== Infinity) this.timer = setTimeout(() => this.trim(), Math.ceil(next - now));
  }
  // Call ONLY after a successful new Files.info, never as an authorization check.
  reuse(key: string, info: Stamp) {
    const old = this.cached.get(key);
    if (!old) return;
    if (old.expires <= performance.now() || old.path !== info.path || old.modified !== info.modified || old.blob.size !== info.size) {
      this.drop(key); return;
    }
    this.cached.delete(key);
    this.cached.set(key, old);
    return old.blob;
  }
  store(key: string, info: Stamp, blob: Blob) {
    this.drop(key);
    if (info.modified <= 0 || blob.size !== info.size || blob.size > this.limit) return;
    this.cached.set(key, { path: info.path, modified: info.modified, blob, expires: performance.now() + this.ttl });
    this.bytes += blob.size;
    this.trim();
  }
  // Concurrent mounts join the same metadata check and download. A navigation away
  // aborts immediately once the last user has left, even before a fetch starts.
  join(key: string, run: (signal: AbortSignal) => Promise<Blob | null>) {
    let task = this.pending.get(key);
    if (!task) {
      const abort = new AbortController();
      const promise = run(abort.signal).finally(() => {
        if (this.pending.get(key)?.abort === abort) this.pending.delete(key);
      });
      task = {abort, promise, users: 0};
      this.pending.set(key, task);
    }
    const joined = task;
    joined.users++;
    let released = false;
    return {promise: joined.promise, release: () => {
      if (released) return;
      released = true;
      if (--joined.users === 0 && this.pending.get(key) === joined) {
        this.pending.delete(key); joined.abort.abort();
      }
    }};
  }
}

// A blob only reaches the renderer after the current Files check. Concurrent
// displays of that exact object can share the browser's image/decode cache.
// This does not turn the short-lived byte cache into a cache of live URLs.
export class DisplayURLs {
  private shown = new WeakMap<Blob, {url: string; count: number}>();
  acquire(blob: Blob) {
    let entry = this.shown.get(blob);
    if (!entry) {
      entry = {url: URL.createObjectURL(blob), count: 0};
      this.shown.set(blob, entry);
    }
    const held = entry;
    held.count++;
    let closed = false;
    return {url: held.url, release: () => {
      if (closed) return;
      closed = true;
      if (--held.count === 0) {
        this.shown.delete(blob);
        URL.revokeObjectURL(held.url);
      }
    }};
  }
}
