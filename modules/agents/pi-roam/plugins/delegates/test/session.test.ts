import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, type JsonValue, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, ServerCommands, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  callAnswer,
  ids,
  owner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";

it("runs a task and tracks the exact reply without queueing other clients' work", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(45_000), BACKGROUND_CONTEXT);
  let server = await testServer({ plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER] }, ctx);
  t.after(() => server.close(BACKGROUND_CONTEXT));
  const by = await owner(server, ctx);
  const workspace = await server.host.root(async root => (await root.get(Things, {})).pi({}, root), ctx);
  const provider = await testModelProvider(
    server,
    {
      workspace,
      by,
      script: ["First answer", callAnswer("bash", { command: "sleep 3" }), "Second answer", "Third answer"],
    },
    ctx,
  );
  const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
  const { project, privateSession } = await server.host.root(async root => {
    const things = await root.get(Things, {});
    const author = { kind: "person", person: by.person } as const;
    const { workspace: project } = await makeWorkspace(
      things,
      Project,
      {
        workspace,
        name: "Sample",
        by: author,
        input: { folder: server.home, model },
      },
      root,
    );
    const { workspace: privateSession } = await makeWorkspace(
      things,
      SessionWorkspace,
      {
        workspace: project,
        name: "\x1b[31mNot delegated\x1b[0m",
        by: author,
        input: {},
      },
      root,
    );
    return { project, privateSession };
  }, ctx);
  const command = (await server.host.registry(ServerCommands, ctx)).value.get("david.delegates")!;
  const call = async (op: string, args: JsonValue = {}) =>
    (await command.run(ctx, { op, args })) as Record<string, JsonValue>;
  const { projects } = await call("list_projects");
  assert.deepEqual(projects, [{ name: "Sample", project, folder: server.home }]);
  const initial = (await call("list_sessions")).sessions;
  assert.ok(Array.isArray(initial));
  assert.equal(initial.length, 1);
  assert.partialDeepStrictEqual(initial[0], { session: privateSession, delegated: false, submission: null });
  await assert.rejects(call("get_session", { session: privateSession, submission: 1 }), /Unknown delegated session/);
  const args = { project, prompt: "Hello", request_id: "one" };
  const first = await call("start_session", args);
  const session = first.session as string;
  const inspect = (submission: JsonValue, wait_seconds = 10) =>
    call("get_session", { session, submission, wait_seconds });
  assert.equal((await inspect(first.submission!)).answer, "First answer");
  assert.deepEqual(await call("start_session", args), first);
  await assert.rejects(call("start_session", { ...args, prompt: "different" }), /different arguments/);
  const next = { session, prompt: "Slow task", request_id: "two" };
  const second = await call("send_message", next);
  assert.deepEqual(await call("send_message", next), second);
  await assert.rejects(call("send_message", { ...next, prompt: "changed" }), /different arguments/);
  await assert.rejects(call("send_message", { ...next, request_id: "three" }), /busy/);
  assert.equal((await inspect(second.submission!, 0)).state, "working");
  assert.equal((await inspect(second.submission!, 1)).state, "working");
  assert.equal((await inspect(first.submission!)).answer, "First answer");
  assert.equal((await call("stop_session", { session })).stopped, true);
  assert.equal((await inspect(second.submission!)).state, "stopped");
  assert.equal((await call("get_session", { session })).state, "stopped");
  const listed = (await call("list_sessions")).sessions;
  assert.ok(Array.isArray(listed));
  assert.equal(listed.length, 2);
  assert.deepEqual(server.errors, []);
  server = await server.restart(ctx);
  const output = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [import.meta.dirname + "/../cli.mjs", "--dir", server.dataDir, ...args],
      { cwd: server.home },
    );
    return stdout;
  };
  const cli = async (...args: string[]) => JSON.parse(await output("--json", ...args));
  assert.match(await output("sessions"), /\tNot delegated\n/);
  assert.equal((await cli("sessions")).sessions.find((s: { session: string }) => s.session === privateSession).name,
    "\x1b[31mNot delegated\x1b[0m");
  assert.equal((await cli("show", session, String(first.submission))).answer, "First answer");
  assert.equal((await cli("start", ".", "Hello", "--request-id", "one")).session, session);
  const launched = await cli("start", "Sample", "New session", "--wait");
  assert.equal(launched.answer, "First answer");
  assert.notEqual(launched.session, session);
  assert.equal((await cli("sessions")).sessions.length, 3);
  assert.equal((await cli("sessions", ".")).sessions.length, 3);
  assert.equal((await cli("sessions", ".", "--delegated")).sessions.length, 2);
  assert.deepEqual(server.errors, []);
});
