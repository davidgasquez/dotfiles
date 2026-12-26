import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { pluginFile } from "@earendil-works/chord/plugins";

type Page = { url: string; text: string };

// Keep untrusted HTML off the session worker, with no secrets or user files.
async function load(url: string, signal?: AbortSignal) {
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
  const dir = await realpath(join(data, "pi-roam/defuddle"));
  const script = await realpath(pluginFile("fetch.ts"));
  const { stdout } = await promisify(execFile)(process.execPath, ["--permission", "--allow-net",
    `--allow-fs-read=${dir}`, `--allow-fs-read=${script}`, script, dir, url],
    // A JSON escape can take six bytes per UTF-16 code unit, plus URL and envelope.
    { signal, timeout: 20_000, env: {}, maxBuffer: 6 * 4_000_000 + 128_000 });
  return parsePage(stdout);
}

export function parsePage(stdout: string): Page {
  const page: Page | { error: string } = JSON.parse(stdout);
  if ("error" in page) throw new Error(page.error || "Page extraction failed.");
  return page;
}

function chunk({ url, text }: Page, offset: number): Page & { nextOffset?: number } {
  let end = offset + 40_000;
  if (end >= text.length) return { url, text: text.slice(offset) };
  // Don't split a UTF-16 surrogate pair across responses.
  if (text.codePointAt(end - 1)! > 0xffff) end--;
  return { url, text: text.slice(offset, end), nextOffset: end };
}

// A transcript can disappear or shift on a second request. Keep a few long pages
// for interleaved reads, without extending their expiry on a cache hit.
export function pageReader(fetch = load) {
  const pages = new Map<string, { page: Page; until: number }>();
  return async (input: string, offset = 0, signal?: AbortSignal, cacheHit?: () => void) => {
    signal?.throwIfAborted();
    const now = Date.now();
    for (const [key, entry] of pages) if (entry.until <= now) pages.delete(key);
    const cached = pages.get(input);
    if (offset > 0 && cached) {
      pages.delete(input);
      pages.set(input, cached);
      cacheHit?.();
      return chunk(cached.page, offset);
    }
    const page = await fetch(input, signal);
    const part = chunk(page, offset);
    pages.delete(input);
    if (part.nextOffset) {
      pages.set(input, { page, until: Date.now() + 300_000 });
      if (pages.size > 3) pages.delete(pages.keys().next().value!);
    }
    return part;
  };
}
