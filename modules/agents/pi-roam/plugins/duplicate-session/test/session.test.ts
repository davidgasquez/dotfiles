import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  BACKGROUND_CONTEXT, CompactionEntry, constant, defineFacet, isChordError, ResetEntry, UserEntry, sessionOf,
  uuidv7, withAbortSignal, withTicks, Workspace,
} from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { callerKey, makeWorkspace, SessionAccess, Things, workspaceServer } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, ROOT_MAIN, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, person, TEST_MODEL_PROVIDER, testModelProvider, testPlugin, testServer } from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { Duplicates, History, messages } from "../plugin.ts";

it("refuses an owner with workspace access but no transcript Read before starting a worker", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(10000), BACKGROUND_CONTEXT);
  const facet = defineFacet(host => {
    workspaceServer(host, SessionWorkspace, {});
    host.serve(SessionAccess, ({ callerKey: key }, principal) => {
      assert.equal(key, callerKey(principal));
      return { answer: constant({ agentThing: ids.thing("agent"), ticks: [] }) };
    });
  });
  const plugin = await testPlugin(import.meta.dirname + "/..", {
    kind: "server", stubs: [{ name: "sessions", facet }],
  }, ctx);
  t.after(() => plugin.close(BACKGROUND_CONTEXT));
  const by = await owner(plugin, ctx);
  const session = await plugin.root(async root => {
    const things = await root.get(Things, {});
    const made = await makeWorkspace(things, SessionWorkspace, {
      workspace: await things.pi({}, root), name: "Protected", by: { kind: "person", person: by.person }, input: {},
    }, root);
    return sessionOf(made.workspace);
  }, ctx);
  await plugin.root(async user => {
    const copies = await user.get(Duplicates, {});
    await assert.rejects(copies.make({ session }, user), error => {
      assert.ok(isChordError(error, "forbidden"));
      assert.deepEqual(error.details, { message: messages.message("noRead") });
      return true;
    });
  }, ctx, { principal: by });
  assert.deepEqual(plugin.errors, []);
});

it("copies committed history privately and continues with independent model context", async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(60000), BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER] }, ctx);
  try {
    const by = await owner(server, ctx);
    const workspace = await server.host.root(async root => (await root.get(Things, {})).pi({}, root), ctx);
    const provider = await testModelProvider(server, { by, workspace, script: ["First answer", "Next answer"] }, ctx);
    const model = { provider, model: ids.model("faux-thinking"), thinking: "high" } as const;
    const editor = await person(server, { name: "Editor", in: [workspace] }, ctx);
    await assert.rejects(server.host.root(root => root.get(Duplicates, {}), ctx, { principal: editor }),
      error => isChordError(error, "forbidden"));
    await server.host.root(async root => {
      const made = await makeWorkspace(await root.get(Things, {}), SessionWorkspace, {
        workspace, name: "Original", by: { kind: "person", person: by.person }, input: { model, shared: true },
      }, root);
      const session = sessionOf(made.workspace);
      const opensWith = { kind: "app", app: CodingApp } as const;
      await withTicks(await root.get(Workspace, { workspace: session }), "rename")!.setOpensWith({ opensWith }, root);
      const original = await root.get(SessionControl, { session });
      async function send(control: typeof original, text: string, count: number) {
        await control.send({ text, requestId: uuidv7(), author: by }, root);
        for (;;) {
          const result = await control.answer({ entries: 50 }, root);
          if (result.state === "idle" && result.answers.length >= count) return result.answers.map(a => a.text);
          await delay(30, undefined, { signal: ctx.abortSignal });
        }
      }
      assert.deepEqual(await send(original, "Original question", 1), ["First answer"]);
      await assert.rejects(server.host.root(user => user.get(History, { session }), ctx, { principal: by }),
        error => isChordError(error, "forbidden"));
      const copy = await server.host.root(async user => (await user.get(Duplicates, {})).make({ session }, user), ctx, { principal: by });
      assert.notEqual(copy, session);
      const info = (await root.get(Workspace, { workspace: copy })).info.value;
      assert.equal(info.name, "Copy of Original");
      assert.equal(info.parent, workspace);
      assert.deepEqual(info.opensWith, opensWith);
      assert.ok(info.present && info.private);
      const read = async (id: typeof session) => (await root.get(History, { session: id })).snapshot({}, root);
      const before = await read(session);
      const copied = await read(copy);
      assert.equal(copied.entries.length, before.entries.length);
      assert.deepEqual(copied.model, model);
      assert.deepEqual(copied.location, before.location);
      // The scripted provider chooses its answer by counting prior assistant messages in its actual request.
      const next = await root.get(SessionControl, { session: copy });
      assert.deepEqual(await send(next, "Only in copy", 2), ["First answer", "Next answer"]);
      assert.deepEqual(await read(session), before);
    }, ctx);
    assert.deepEqual(server.errors, []);
  } finally { await server.close(BACKGROUND_CONTEXT); }
});

it("keeps a session working nowhere and copies its view and compaction even with no entries", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(60000), BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [import.meta.dirname + "/.."] }, ctx);
  try {
    const by = await owner(server, ctx);
    await server.host.root(async root => {
      const things = await root.get(Things, {});
      const workspace = await things.pi({}, root);
      const opensWith = ids.view("example.view");
      const made = await makeWorkspace(things, SessionWorkspace, {
        workspace, name: "No folder", by: { kind: "person", person: by.person }, input: { opensWith },
      }, root);
      const session = sessionOf(made.workspace);
      const access = await root.get(SessionAccess, { session, callerKey: callerKey(by) });
      const agent = withTicks(await root.get(AgentKind.contract, {
        workspace: session, thing: access.answer.value!.agentThing,
      }), "configure")!;
      assert.ok(agent.location.value, "new sessions start in a scratch folder");
      await agent.moveLocation({ location: null }, root);
      const compaction = { enabled: false, modelOverrides: { "test/model": { reserveTokens: 42 } } };
      await agent.setCompaction({ conversation: ROOT_MAIN, compaction }, root);
      const makeCopy = () => server.host.root(async user => (await user.get(Duplicates, {})).make({ session }, user), ctx, { principal: by });
      const stderr = t.mock.method(process.stderr, "write");
      const copy = await makeCopy();
      const info = (await root.get(Workspace, { workspace: copy })).info.value;
      assert.deepEqual(info.opensWith, { kind: "view", view: opensWith });
      const snapshot = await (await root.get(History, { session: copy })).snapshot({}, root);
      assert.equal(snapshot.location, null);
      assert.deepEqual(snapshot.compaction, compaction);
      assert.deepEqual(snapshot.entries, []);

      // An owner cannot use the server-only transfer to reach an archived session.
      const parent = withTicks(await root.get(Workspace, { workspace }), "move")!;
      await parent.archiveWorkspace({ workspace: session, archived: true }, root);
      assert.equal(access.answer.value, null);
      await assert.rejects(makeCopy(), error => isChordError(error, "forbidden"));
      const lines = stderr.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("david.duplicate:"));
      assert.equal(lines.length, 2);
      assert.match(lines[0]!, /^david\.duplicate: task=duplicate outcome=success ms=\d+\n$/);
      assert.match(lines[1]!, /^david\.duplicate: task=duplicate outcome=error ms=\d+\n$/);
    }, ctx);
    assert.deepEqual(server.errors, []);
  } finally { await server.close(BACKGROUND_CONTEXT); }
});

it("rebases context edits, handoff and compaction boundaries across history pages", async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(60000), BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [import.meta.dirname + "/.."] }, ctx);
  try {
    const by = await owner(server, ctx);
    await server.host.root(async root => {
      const things = await root.get(Things, {});
      const made = await makeWorkspace(things, SessionWorkspace, {
        workspace: await things.pi({}, root), name: "Long", by: { kind: "person", person: by.person }, input: {},
      }, root);
      const session = sessionOf(made.workspace);
      const history = await root.get(History, { session });
      const entries = Array.from({ length: 102 }, (_, i) => ({
        id: 1000 + i * 2, kind: UserEntry.kind,
        model: [{ role: "user", timestamp: Date.now(), content: [{ type: "text", text: `Question ${i}` }] }],
      }));
      entries[1]!.kind = ResetEntry.kind;
      entries[101]!.kind = CompactionEntry.kind;
      // A broken reference rolls back the entire import; the next valid seed still succeeds.
      await assert.rejects(history.seed({ entries: [entries[0], { ...entries[1], head: 999 }] }, root), error => {
        assert.ok(isChordError(error, "invalid"));
        assert.deepEqual(error.details, { message: messages.message("missingEntry") });
        return true;
      });
      await history.seed({ entries: entries.map((entry, i) => ({
        ...entry,
        ...(i === 1 && { head: entry.id }),
        ...(i === 100 && { edits: [{ target: entries[3]!.id, action: "omit" }] }),
        ...(i === 101 && { head: entries[2]!.id, data: { reason: "manual" } }),
      })) }, root);
      await assert.rejects(history.seed({ entries }, root), error => isChordError(error, "invalid"));
      const copy = await server.host.root(async user => (await user.get(Duplicates, {})).make({ session }, user), ctx, { principal: by });
      const result = await (await root.get(History, { session: copy })).snapshot({}, root);
      const rows = result.entries as EntryRecord[];
      assert.equal(rows.length, 102);
      assert.equal(rows[1]!.head, rows[1]!.id);
      assert.equal(rows[100]!.edits?.[0]?.target, rows[3]!.id);
      assert.equal(rows[101]!.head, rows[2]!.id);
    }, ctx);
    assert.deepEqual(server.errors, []);
  } finally { await server.close(BACKGROUND_CONTEXT); }
});
