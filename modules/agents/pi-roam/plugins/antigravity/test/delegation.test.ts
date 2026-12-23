import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, sessionOf, until, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import { callerKey, makeThing, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { AntigravityModels } from "../plugin.ts";

test("folder and file snapshots, automatic parallel child approvals, independent resume and failed subagent reports", async t => {
  const dir = await mkdtemp(join(tmpdir(), "roam-delegate-"));
  const env = process.env.PATH;
  t.after(async () => { process.env.PATH = env; await rm(dir, { recursive: true, force: true }); });
  const cli = await readFile(new URL("./fake-agy.mjs", import.meta.url), "utf8");
  await writeFile(join(dir, "agy"), `#!${process.execPath}\n${cli}`, { mode: 0o700 });
  for (const flag of ["saved", "delegation"]) await writeFile(join(dir, flag), "");
  const folder = join(dir, "sample dir");
  await mkdir(folder);
  await writeFile(join(folder, "item.ts"), "file snapshot");
  await writeFile(join(folder, "other.ts"), "not included recursively");
  process.env.PATH = `${dir}:${env}`;
  const ctx = withAbortSignal(AbortSignal.timeout(20000), BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [join(import.meta.dirname, "..")] }, ctx);
  t.after(() => server.close(BACKGROUND_CONTEXT));
  const me = await owner(server, ctx);
  const client = await server.client(me, ctx);
  const by = { kind: "person", person: me.person } as const;
  await server.host.root(async root => {
    const things = await root.get(Things, {});
    const workspace = await things.pi({}, root);
    const { thing } = await makeThing(things, AntigravityModels, { by, workspace, name: "Antigravity", input: {} }, root);
    const provider = await root.get(AntigravityModels.contract, { workspace, thing });
    await until(provider.models, m => m.rows.length > 0, root);
    const { workspace: place } = await makeWorkspace(things, SessionWorkspace, {
      by, workspace, name: "Test", input: { model: { provider: thing, model: ids.model("gemini-4-neon"), thinking: "high" } },
    }, root);
    const session = sessionOf(place);
    const control = await root.get(SessionControl, { session });
    await client.root(async user => {
      const access = await user.get(SessionAccess, { session, callerKey: callerKey({ ...by, name: "David" }) });
      const current = await until(access.answer, v => !!v, user);
      const agent = await user.get(AgentKind.contract, { workspace: place, thing: current!.agentThing });
      const conversation = await until(agent.main, v => !!v, user);
      const location = await until(agent.location, v => !!v, user);
      const target = await user.get(AgentConversation, { session, conversation: conversation! });
      const mention = (label: string, path: string) => ({ kind: "mention" as const, type: "pi.files.file" as MentionTypeName,
        label, subject: { machine: location!.machine, path } });
      await target.submit!({ parts: ["inspect ", mention("sample dir/", folder), " and ", mention("item.ts", join(folder, "item.ts"))],
        whenBusy: "followUp", requestId: uuidv7() }, user);
    }, ctx);
    for (;;) {
      const result = await control.answer({ entries: 20 }, root);
      if (result.state === "idle" && result.answers.length >= 2) break;
      await delay(30, undefined, { signal: ctx.abortSignal });
    }
  }, ctx);
  const frames = (await readFile(join(dir, "frames"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const prompts = frames.filter(f => f.method === "session/prompt").map(f => f.params);
  const main = prompts[0];
  const text = main.prompt[0].text;
  assert.match(text, /^inspect @sample dir\/ and @item.ts/);
  assert.match(text, /other\.ts/);
  assert.match(text, /file snapshot/);
  assert.doesNotMatch(text, /not included recursively|<sender/);
  const child = (task: string) => prompts.find(p => p.prompt[0].text.endsWith(`\n${task}`)).sessionId;
  const alpha = child("alpha"), beta = child("beta");
  assert.equal(new Set([main.sessionId, alpha, beta]).size, 3);
  assert.equal(child("follow up"), alpha);
  const report = prompts.at(-1);
  assert.equal(report.sessionId, main.sessionId);
  assert.match(report.prompt[0].text, /Pi subagent "async" \(failed\):.*Request rate exceeded/s);
  const { a, b, follow, failure, status } = JSON.parse(await readFile(join(dir, "reports"), "utf8"));
  assert.deepEqual(a, { failed: false, value: { text: `${alpha} :allow_once` } });
  assert.deepEqual(b, { failed: false, value: { text: `${beta} :allow_once` } });
  assert.deepEqual(follow, { failed: false, value: { text: `Answer from ${alpha}` } });
  assert.equal(failure.failed, true);
  assert.match(failure.value.error, /Request rate exceeded/);
  assert.doesNotMatch(failure.value.error, /private/);
  assert.equal(status.failed, true);
  assert.equal(status.value.state, "failed");
  assert.deepEqual(server.errors, []);
});
