import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { TestContext } from "node:test";

export function fakeAgy(t: TestContext, ...flags: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "roam-agy-"));
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); });
  const cli = readFileSync(new URL("./fake-agy.mjs", import.meta.url), "utf8");
  writeFileSync(join(dir, "agy"), `#!${process.execPath}\n${cli}`, { mode: 0o700 });
  for (const flag of flags) writeFileSync(join(dir, flag), "");
  // Only integration tests need other executables (e.g. Chrome).
  process.env.PATH = flags.length ? dir + delimiter + path : dir;
  const log = (name = "frames") => readFileSync(join(dir, name), "utf8").trim().split("\n").map(line => JSON.parse(line));
  return { dir, log };
}
