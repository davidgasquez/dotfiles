import assert from "node:assert/strict";
import { it } from "node:test";
import { empty, lines, summary } from "../counts.ts";

it("combines additions and deletions without dropping rename-only or binary files", async () => {
  const result = await summary(async () => ({
    files: [
      { path: "a", status: "modified", additions: 1200, deletions: 1, binary: false },
      { path: "b", status: "deleted", additions: 0, deletions: 55, binary: false },
      { path: "c", status: "renamed", additions: 0, deletions: 0, binary: true },
    ],
    folders: [], cut: false,
  }));
  assert.deepEqual(result, { added: 1200, removed: 56, files: 3, partial: false });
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
  assert.deepEqual(result, { files: 102, added: 336, removed: 0, partial: false });
});

it("reports the file count without walking large generated trees", async () => {
  const result = await summary(async folder => {
    assert.equal(folder, undefined);
    return { files: [], folders: [{ path: "dist", files: 8000 }], cut: false };
  });
  assert.deepEqual(result, { ...empty, files: 8000, partial: true });
});
