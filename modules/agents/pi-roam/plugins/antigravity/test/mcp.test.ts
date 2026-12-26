import assert from "node:assert/strict";
import { request } from "node:http";
import { test, type TestContext } from "node:test";
import { listenMcp, type Invoke, type McpResult } from "../mcp.ts";

const catalog = ["pi__test__search", "pi__test__draw"].map(name => ({ name, description: "Test", inputSchema: { type: "object" } }));
async function fixture(t: TestContext, call: Invoke = async () => ({ content: [] })) {
  const turn = new AbortController();
  t.after(() => turn.abort());
  const server = await listenMcp(turn.signal, catalog, call);
  const auth = server.headers[0].value;
  const headers = { Authorization: auth, "Content-Type": "application/json" };
  async function send(frame: object, signal?: AbortSignal) {
    return fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...frame }), signal });
  }
  async function rpc(method: string, params = {}) {
    const response = await send({ id: 0, method, params });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    const body = await response.json();
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.id, 0);
    return body;
  }
  return { server, turn, headers, send, rpc };
}

const search = { id: "search", method: "tools/call", params: { name: "pi__test__search" } };

test("stateless JSON discovery and the current Pi Roam schemas", async t => {
  const { server, send, rpc } = await fixture(t);
  assert.equal(server.type, "http");
  assert.equal(server.name, "pi-roam");
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  assert.equal(server.headers[0].name, "Authorization");
  assert.equal((await rpc("server/discover")).error.code, -32601);
  const { result } = await rpc("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.deepEqual(result.capabilities, { tools: {} });
  assert.equal(result.serverInfo.name, "pi-roam");
  const ack = await send({ method: "notifications/initialized" });
  assert.equal(ack.status, 202);
  assert.equal(ack.headers.get("content-type"), null);
  assert.equal(await ack.text(), "");
  const tools = (await rpc("tools/list")).result.tools;
  assert.deepEqual(tools, catalog);
});

test("pass exact arguments, text, images and tool errors; hide exceptions", async t => {
  const calls: unknown[] = [];
  const output: McpResult = { content: [{ type: "text", text: "Pi" }, { type: "image", mimeType: "image/png", data: "AA==" }] };
  const { rpc } = await fixture(t, async (name, args) => {
    calls.push([name, args]);
    if (args.query === "fail") throw new Error("private");
    return name === "pi__test__draw" ? output : { content: [], isError: true };
  });
  const args = { shapes: [1, 2] };
  assert.deepEqual((await rpc("tools/call", search.params)).result, { content: [], isError: true });
  assert.deepEqual((await rpc("tools/call", { name: "pi__test__draw", arguments: args })).result, output);
  assert.deepEqual(calls, [["pi__test__search", {}], ["pi__test__draw", args]]);
  const failure = await rpc("tools/call", { name: "pi__test__search", arguments: { query: "fail" } });
  assert.equal(failure.error.code, -32603);
  assert(!JSON.stringify(failure).includes("private"));
});

test("reject invalid frames and tool inputs before dispatch", async t => {
  let calls = 0;
  const { server, headers, send, rpc } = await fixture(t, async () => { calls++; return { content: [] }; });
  const bad = await fetch(server.url, { method: "POST", headers, body: "{" });
  assert.equal((await bad.json()).error.code, -32700);
  assert.equal((await (await send({ ...search, id: null })).json()).error.code, -32600);
  assert.equal((await send({ method: "tools/call", params: search.params })).status, 202);
  for (const params of [
    { name: "other" }, { name: 7 }, { name: "pi__test__draw", arguments: [] }, { name: "pi__test__draw", arguments: null },
  ]) assert.equal((await rpc("tools/call", params)).error.code, -32602);
  assert.equal(calls, 0);
});

test("require a per-turn bearer, loopback Host, no Origin and bounded JSON even for chunked requests", async t => {
  const { server, headers } = await fixture(t);
  const other = await fixture(t);
  assert(/^Bearer [\w-]{40,}$/.test(headers.Authorization));
  assert(other.headers.Authorization !== headers.Authorization);
  const post = (override: Record<string, string>, body = "{}") => new Promise((resolve, reject) => {
    const req = request(server.url, { method: "POST", headers: { ...headers, ...override } }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
  assert.equal(await post({ Authorization: "" }), 401);
  assert.equal(await post(other.headers), 401);
  assert.equal(await post({ Origin: "null" }), 403);
  assert.equal(await post({ Host: "foreign.example" }), 403);
  assert.equal(await post({ "Content-Type": "text/plain" }), 415);
  assert.equal(await post({}, "x".repeat(1024 * 1024 + 1)), 413);
  assert.equal((await fetch(server.url, { headers })).status, 405);
});

test("cancel pending tools by request ID, disconnect or turn shutdown", async t => {
  for (const source of ["notification", "disconnect", "turn"]) {
    const started = Promise.withResolvers<AbortSignal>();
    const cancelled = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { turn, send, rpc } = await fixture(t, async (_, __, signal) => {
      started.resolve(signal);
      signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
      await release.promise; // Transport cancellation must not wait for tool cleanup.
      signal.throwIfAborted();
      return { content: [] };
    });
    const client = new AbortController();
    const response = send(search, client.signal);
    const signal = await started.promise;
    assert(!signal.aborted);
    if (source === "notification") {
      const cancel = (requestId: string) => send({ method: "notifications/cancelled", params: { requestId } });
      await cancel("other");
      assert(!signal.aborted);
      assert.equal((await cancel(search.id)).status, 202);
      const stopped = await response;
      assert.equal(stopped.status, 202);
      assert.equal(stopped.headers.get("content-type"), null);
      await rpc("ping");
    } else {
      if (source === "turn") turn.abort();
      else client.abort();
      await assert.rejects(response);
      if (source === "turn") await assert.rejects(send(search));
    }
    await cancelled.promise;
    assert(signal.aborted);
    release.resolve();
  }
});
