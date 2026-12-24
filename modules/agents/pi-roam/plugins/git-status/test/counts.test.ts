import assert from "node:assert/strict";
import { it } from "node:test";
import { badge, empty, lines, summary } from "../counts.ts";

it("combines additions and deletions without dropping rename-only or binary files", async () => {
  const result = await summary(async () => ({
    files: [
      { path: "a", status: "modified", additions: 1200, deletions: 1, binary: false },
      { path: "b", status: "deleted", additions: 0, deletions: 55, binary: false },
      { path: "c", status: "renamed", additions: 0, deletions: 0, binary: true },
    ],
    folders: [], cut: false,
  }));
  assert.deepEqual(result, { added: 1200, removed: 56, files: 3, coverage: "complete" });
  assert.equal(badge(result).fileText, undefined);
  assert.equal(lines(result.added), "1.2K");
});

it("includes nested groups without double-counting their files", async () => {
  const added = (n: number) => ({ path: "test", status: "added" as const, additions: n, deletions: 0, binary: false });
  const result = await summary(async folder => {
    if (!folder) return { files: [added(20)], folders: [{ path: "src", files: 101 }], cut: false };
    if (folder === "src") return { files: [added(116)], folders: [{ path: "src/plugins", files: 100 }], cut: false };
    assert.equal(folder, "src/plugins");
    return { files: Array.from({ length: 100 }, () => added(2)), folders: [], cut: false };
  });
  assert.deepEqual(result, { files: 102, added: 336, removed: 0, coverage: "complete" });
});

it("reports the file count without walking large generated trees", async () => {
  const result = await summary(async folder => {
    assert.equal(folder, undefined);
    return { files: [], folders: [{ path: "dist", files: 8000 }], cut: false };
  });
  assert.deepEqual(result, { ...empty, files: 8000, coverage: "filesOnly" });
  assert.equal(badge(result).fileText, "8K files");
  assert.equal(badge(result).label, "8000 changed files");
});

it("marks a truncated root as a lower bound without rounding up", async () => {
  const result = await summary(async () => ({ files: [], folders: [{ path: "dist", files: 3099 }], cut: true }));
  const { fileText, label } = badge(result);
  assert.equal(fileText, "3K+ files");
  assert.match(label, /^At least 3099 changed files/);
});

it("keeps the root's exact file count when a grouped listing is cut", async () => {
  const result = await summary(async folder => folder
    ? { files: [], folders: [], cut: true }
    : { files: [], folders: [{ path: "src", files: 100 }], cut: false });
  assert.equal(badge(result).fileText, "100 files");
  assert.match(badge(result).label, /^100 changed files/);
});
