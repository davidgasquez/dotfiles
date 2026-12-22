import assert from "node:assert/strict";
import { it } from "node:test";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { type EntryId, type EntryRecord, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { cleanTitle, defaultName } from "../title.ts";
import { firstText } from "../worker.ts";

it("matches native whitespace and UTF-16 truncation", () => {
  assert.equal(defaultName("   fix\n\0\tthe sidebar  "), "fix the sidebar");
  assert.equal(defaultName("a".repeat(99) + "🪴 more"), "a".repeat(99));
  assert.equal(defaultName("a".repeat(98) + "🪴 more"), "a".repeat(98) + "🪴");
});

it("keeps concise titles and rejects malformed or long responses", () => {
  assert.equal(cleanTitle('Title: "C++ Build Options".'), "C++ Build Options");
  assert.equal(cleanTitle("  Ajustar el menú  "), "Ajustar el menú");
  for (const raw of [
    "",
    "...",
    "one\ntwo",
    "fake\u202etitle",
    "<b>hi</b>",
    "x".repeat(41),
    "one two three four five six seven",
  ]) {
    assert.equal(cleanTitle(raw), undefined);
  }
});

const input: EntryRecord = {
  id: 1 as EntryId,
  conversationId: ROOT_CONVERSATION_ID,
  kind: INPUT_ENTRY,
  data: { author: { kind: "person" }, chat: { messages: 1 }, mentions: [{ blocks: 1 }] },
  model: [
    {
      role: "user",
      timestamp: 100,
      content: ["sender", "chat", "Fix @file", "contents"].map((text) => ({ type: "text", text })),
    },
  ],
};

it("reads typed text without the sender, chat digest or expanded files", () => {
  assert.equal(firstText([input], 99), "Fix @file");
});

it("does not backfill old sessions or title plugin and agent messages", () => {
  assert.equal(firstText([input], 101), undefined);
  for (const kind of ["agent", "plugin", "subagent"]) {
    assert.equal(firstText([{ ...input, data: { author: { kind } } }, input], 99), undefined);
  }
});
