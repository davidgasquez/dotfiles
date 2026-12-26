import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, RolePersons, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  callAnswer,
  ids,
  owner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { Access } from "../access.ts";
import { MCP_PATH } from "../plugin.ts";
import { agent, describeAgent } from "./agent.ts";
import { mcp } from "./mcp.ts";

it("pairs Grok and ChatGPT independently without creating people or accepting dashboard credentials", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(45_000), BACKGROUND_CONTEXT);
  const server = await testServer({ plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER] }, ctx);
  t.after(() => server.close(BACKGROUND_CONTEXT));
  t.after(() => mock.restoreAll());
  const by = await owner(server, ctx);
  const client = await server.client(by, ctx);
  const workspace = await server.host.root(async root => (await root.get(Things, {})).pi({}, root), ctx);
  const provider = await testModelProvider(
    server,
    {
      by,
      workspace,
      script: [
        callAnswer("bash", { command: "printf from-grok > delegation-check" }),
        "Grok's reply",
        callAnswer("bash", { command: "printf +chatgpt >> delegation-check" }),
        "ChatGPT's reply",
      ],
    },
    ctx,
  );
  const { workspace: project } = await server.host.root(
    async root =>
      makeWorkspace(
        await root.get(Things, {}),
        Project,
        {
          workspace,
          name: "Project",
          by: { kind: "person", person: by.person },
          input: { folder: server.home, model: { provider, model: ids.model("faux-1"), thinking: "off" } },
        },
        root,
      ),
    ctx,
  );
  const { workspace: privateSession } = await server.host.root(async root => {
    return makeWorkspace(
      await root.get(Things, {}),
      SessionWorkspace,
      { workspace: project, name: "Owner only", by: { kind: "person", person: by.person }, input: {} },
      root,
    );
  }, ctx);
  const oauth = agent(server.port);
  const address = oauth.origin + MCP_PATH;
  const response = await fetch(address, { method: "POST", body: "{}" });
  assert.equal(response.status, 401);
  const metadata = response.headers.get("www-authenticate")!.split('"')[1]!;
  const resource = (await (await fetch(metadata)).json()) as { resource: string };
  assert.equal(resource.resource, address);
  const issuer = (await (await fetch(oauth.origin + "/.well-known/oauth-authorization-server" + MCP_PATH)).json()) as {
    issuer: string;
  };
  assert.equal(issuer.issuer, address);
  assert.equal((await mcp(server.port, server.token(by)).post("ping")).status, 401);
  await client.root(async user => {
    const access = await user.get(Access, {});
    const bearer = await access.connect({ name: "Grok Bot" }, user);
    const grok = mcp(server.port, bearer);
    const init = await grok.post("initialize", { protocolVersion: "2025-11-25" });
    assert.equal(init.body.result.protocolVersion, "2025-11-25");
    assert.equal((await grok.post("tools/list")).body.result.tools.length, 6);
    assert.equal((await grok.modern("tools/list")).body.result.tools.length, 6);
    const { projects } = await grok.call("list_projects");
    assert.deepEqual(projects, [{ project, name: "Project" }]);
    assert.deepEqual(await grok.call("list_sessions", { project }), { sessions: [] });
    for (const op of ["get_session", "stop_session"]) {
      assert.equal(await grok.refused(op, { session: privateSession }), "Unknown delegated session");
    }
    const first = await grok.call("start_session", { project, prompt: "First", request_id: "once" });
    const { session } = first;
    assert.equal(
      (await grok.call("get_session", { session, submission: first.submission, wait_seconds: 10 })).answer,
      "Grok's reply",
    );
    assert.equal(await readFile(join(server.home, "delegation-check"), "utf8"), "from-grok");
    describeAgent();
    // Even a matching challenge must not let a client omit the verifier.
    for (const verifier of [undefined, "short", "!".repeat(43), "a".repeat(129)]) {
      const pairing = await access.connect({ name: "ChatGPT" }, user);
      const challenge = createHash("sha256").update(verifier ?? "").digest("base64url");
      const reply = await oauth.enter(pairing, { code_challenge: challenge });
      assert.equal((await oauth.exchange(reply.get("code")!, { code_verifier: verifier })).status, 400);
    }
    const code = await access.connect({ name: "ChatGPT" }, user);
    assert.equal((await oauth.visit({ code }, { redirect_uri: "https://bad.example/" })).status, 400);
    const tokens = await oauth.signIn(code);
    assert.equal((await oauth.visit({ code })).status, 400);
    const rotated = await oauth.refresh(tokens.refresh);
    assert.equal(rotated.status, 200);
    const chat = mcp(server.port, rotated.body.access_token);
    const { sessions } = await chat.call("list_sessions");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].session, session);
    const second = await chat.call("send_message", { session, prompt: "Second", request_id: "once" });
    assert.equal(
      (await chat.call("get_session", { session, submission: second.submission, wait_seconds: 10 })).answer,
      "ChatGPT's reply",
    );
    assert.equal(await readFile(join(server.home, "delegation-check"), "utf8"), "from-grok+chatgpt");
    await server.host.root(async root => {
      const people = await root.get(RolePersons, { workspace });
      assert.deepEqual(people.persons.value, [by.person]);
      const control = await root.get(SessionControl, { session });
      const { answers } = await control.answer({ entries: 100 }, root);
      assert.deepEqual(
        answers.map(a => a.author?.name),
        ["Grok Bot", "ChatGPT"],
      );
    }, ctx);
    await access.disconnect({ name: "Grok Bot" }, user);
    assert.equal((await grok.post("ping")).status, 401);
    assert.equal((await chat.post("ping")).status, 200);
    await access.disconnect({ name: "ChatGPT" }, user);
    assert.equal((await chat.post("ping")).status, 401);
    assert.equal((await oauth.refresh(rotated.body.refresh_token)).status, 400);
  }, ctx);
  assert.deepEqual(server.errors, []);
});
