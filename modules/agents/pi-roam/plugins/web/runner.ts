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
    { signal, timeout: 20_000, env: {}, maxBuffer: 8_000_000 });
  const page = JSON.parse(stdout);
  if (page.error) throw new Error(page.error);
  return page as Page;
}

function chunk({ url, text }: Page, offset: number): Page & { nextOffset?: number } {
  let end = offset + 40_000;
  if (end >= text.length) return { url, text: text.slice(offset) };
  // Don't split a UTF-16 surrogate pair across responses.
  if (text.codePointAt(end - 1)! > 0xffff) end--;
  return { url, text: text.slice(offset, end), nextOffset: end };
}

// A transcript can disappear or shift on a second request. Keep only the last
// long page in this session's worker; starting at zero always fetches afresh.
export function pageReader(fetch = load) {
  let last: { input: string; page: Page; until: number } | undefined;
  return async (input: string, offset = 0, signal?: AbortSignal) => {
    if (offset > 0 && last?.input === input && last.until > Date.now()) {
      return chunk(last.page, offset);
    }
    const page = await fetch(input, signal);
    const part = chunk(page, offset);
    if (part.nextOffset) last = { input, page, until: Date.now() + 300_000 };
    else if (last?.input === input) last = undefined;
    return part;
  };
}
