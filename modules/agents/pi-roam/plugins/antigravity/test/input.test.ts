import assert from "node:assert/strict";
import test from "node:test";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { conversationId, type ExpandedMention, type InputAuthor, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import type { MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { submitted } from "../input.ts";

const main = ids.conversation("1"), child = ids.conversation("2"), owner = ids.person("owner");
const machine = ids.thing("local", Machine);
const settings = { known: true, ended: false, main, model: null, location: null,
  conversations: new Map([[child, { name: "review" }]]) } as const;
const person = { kind: "person", person: owner, name: "David" } as const;
const folder: ExpandedMention = {
  mention: { type: "pi.files.file" as MentionTypeName, subject: { machine, path: "/src" },
    label: "src/", at: 0, end: 5, outcome: "cut" },
  content: [{ type: "text", text: "listed.ts" }, { type: "text", text: "more entries omitted" }],
};
function entry(author: InputAuthor, mentions: ExpandedMention[] = []): EntryRecord {
  const draft = inputDraft(author, "@src/", mentions, undefined, { text: "private chat", messages: 1 });
  return { ...draft.entry, conversationId: conversationId(main), id: ids.entry(1), model: [{ role: "user", timestamp: 0, content: draft.content }] };
}

test("a folder-only send keeps the bounded snapshot, not chat, sender or guessed @ expansions", () => {
  assert.equal(submitted([entry(person, [folder])], owner, settings, main, machine, false).text,
    "@src/\nlisted.ts\nmore entries omitted");
  assert.equal(submitted([entry(person)], owner, settings, main, machine, false).text, "@src/");
});

test("unsupported mentions reject the entire message rather than sending partial or unreadable data", () => {
  const send = (mention: ExpandedMention) => submitted([entry(person, [folder, mention])], owner, settings, main, machine, false);
  for (const outcome of ["unavailable", "failed", "over"] as const) {
    assert.throws(() => send({ ...folder, mention: { ...folder.mention, outcome } }), /could not include/);
  }
  assert.throws(() => send({ ...folder, mention: { ...folder.mention, subject: { machine: "remote", path: "/src" } } }), /local/);
  assert.throws(() => send({ ...folder, mention: { ...folder.mention, type: "pi.sessions.session" as MentionTypeName } }), /local/);
  assert.throws(() => send({ ...folder, content: [{ type: "image", mimeType: "image/png", data: "AAAA" }] }), /images/);
});

test("delegation requires same-session metadata; a report can only continue an existing conversation", () => {
  const task = { kind: "conversation", main: true, conversation: main, name: "main" } as const;
  const report = { kind: "subagent", conversation: child, name: "review", outcome: "failed" } as const;
  const submit = (author: InputAuthor, key = child, resumed = false) => submitted([entry(author)], owner, settings, key, machine, resumed);
  assert.match(submit(task).text, /Task from the main/);
  assert.throws(() => submit(task, main), /owner/);
  assert.throws(() => submit({ ...task, conversation: child }), /owner/);
  assert.throws(() => submit({ ...person, person: ids.person("other") }), /owner/);
  assert.throws(() => submit({ kind: "agent", session: ids.session("other"), name: "main" }), /owner/);
  assert.throws(() => submit(report, main), /owner/);
  assert.throws(() => submit({ ...report, name: "other" }, main, true), /owner/);
  assert.match(submit(report, main, true).text, /review.*failed/);
});
