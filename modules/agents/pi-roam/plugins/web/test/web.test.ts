import assert from "node:assert/strict";
import http from "node:http";
import { Readable, Writable } from "node:stream";
import { brotliCompressSync, deflateSync, gzipSync, zstdDecompressSync } from "node:zlib";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, loadProvider, normalizeContext } from "@earendil-works/pi-roam/v1/worker";
import { pageReader, parsePage } from "../runner.ts";
import { read, markdown, publicAddress } from "../fetch.ts";
import { search } from "../search.ts";

test("search sends only the query through pi-ai and requires evidence from the hosted tool", async () => {
  const provider = (await loadProvider("openai-codex"))!;
  const model = provider.getModels().find(m => m.id === "gpt-6.3-astra")!;
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
  const url = "https://pi.dev/roam";
  const message = { type: "message", id: "msg_1", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: "Pi Roam", annotations: [{ type: "url_citation", url }] }] };
  const item = { type: "web_search_call", status: "completed", id: "ws_1", action: { type: "search", sources: [{ url }] } };
  const run = (output: unknown[]) => search({
    completeSimple: (selected, transcript, options) => provider.streamSimple(selected, normalizeContext(transcript), {
      ...options, transport: "sse", apiKey: "test." + btoa(JSON.stringify(claims)) + ".test",
      async fetch(_, init) {
        const raw = init?.body;
        assert.ok(typeof raw === "string" || raw instanceof Uint8Array);
        const body = JSON.parse(typeof raw === "string" ? raw : zstdDecompressSync(raw).toString());
        assert.equal(body.store, false);
        assert.deepEqual(body.tools, [{ type: "web_search" }]);
        assert.equal(body.tool_choice, "required");
        assert.ok(body.include.includes("web_search_call.action.sources"));
        assert.equal(transcript.messages.length, 1);
        assert.equal(transcript.messages[0]?.content, "Pi Roam");
        // Deliver items individually, not in the final event.
        const response = { id: "resp_1", status: "completed" };
        const events = [{ type: "response.created", response },
          ...output.map((item, output_index) => ({ type: "response.output_item.done", item, output_index })),
          { type: "response.completed", response }];
        return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""),
          { headers: { "content-type": "text/event-stream" } });
      },
    }).result(),
  }, model, "Pi Roam");
  assert.deepEqual(await run([item, message]), { answer: "Pi Roam", sources: [url] });
  await assert.rejects(run([message]), /no completed web search/);
  await assert.rejects(run([{ ...item, status: "failed" }, message]), /no completed web search/);
});

test("search keeps provider diagnostics out of chat", async () => {
  const provider = (await loadProvider("openai-codex"))!;
  const model = provider.getModels().find(m => m.api === "openai-codex-responses")!;
  const errorMessage = "private provider detail";
  for (const throws of [true, false]) {
    await assert.rejects(search({
      async completeSimple() {
        if (throws) throw new Error(errorMessage);
        return { ...fauxAssistantMessage([], { stopReason: "error" }), errorMessage };
      },
    }, model, "example"), { message: "Codex search failed." });
  }
});

test("even an empty child error is a failure, never a page", () => {
  assert.throws(() => parsePage('{"error":""}'), /extraction failed/);
});

test("offsets reassemble one snapshot without markers or broken emoji; offset zero refreshes", async () => {
  const url = "https://example.org/";
  const exact = "a".repeat(40_000);
  const text = exact + "b".repeat(39_999) + "🌍 end";
  let calls = 0;
  const fetch = pageReader(async () => ({ url, text: ++calls === 1 ? text : exact }));
  const first = await fetch(url);
  assert.equal(first.nextOffset, 40_000);
  let hits = 0;
  const second = await fetch(url, first.nextOffset, undefined, () => hits++);
  assert.equal(hits, 1);
  assert.equal(second.nextOffset, 79_999);
  const last = await fetch(url, second.nextOffset);
  assert.deepEqual(last, { url, text: "🌍 end" });
  assert.equal(first.text + second.text + last.text, text);
  assert.equal(calls, 1);
  assert.deepEqual(await fetch(url, 0), { url, text: exact });
  assert.deepEqual(await fetch(url, 40_000), { url, text: "" });
});

test("only public HTTP(S) pages without credentials, including normalized IPs", async () => {
  for (const ip of ["127.1.1.1", "169.254.169.254", "10.0.0.2", "100.100.100.100", "192.168.1.2", "::1",
    "fd00::1", "fe80::a", "::ffff:7f00:1", "2002:7f00:1::", "2001:db8::1"]) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ["1.1.1.1", "2606:4700:4700::1111"]) assert.ok(publicAddress(ip));
  for (const url of ["file:///etc/hosts", "https://user@example.com", "http://127.1/", "https://[::ffff:127.0.0.1]"]) {
    await assert.rejects(read(url), /public/);
  }
});

const defuddle = join(process.env.XDG_DATA_HOME || join(process.env.HOME!, ".local/share"), "pi-roam/defuddle");

test("Defuddle converts local HTML and resolves relative links", async () => {
  const html = '<html><body><article><p>Hello world. <a href="/notes">Details</a></p></article></body></html>';
  const text = await markdown(defuddle, html, "https://example.org/blog");
  assert.match(text, /\[Details\]\(https:\/\/example.org\/notes\)/);
});

test("Roam offers both tools in Code Mode, without silently switching providers", async t => {
  const root = join(import.meta.dirname, "..");
  const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
  t.after(() => server.close(ctx));
  const h = await testHarness(server, { plugins: [root] }, ctx);
  t.after(() => h.close(ctx));
  const code = `text(await api("local__web")); text(await api("local__web__tools"));
    try { await tools.local__web__search({query:"example"}); } catch (e) { text(String(e)); }
    try { await tools.local__web__fetch({url:"http://127.1/"}); } catch (e) { text(String(e)); }`;
  h.respond([fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("Done")])]);
  const stderr = t.mock.method(process.stderr, "write");
  assert.equal((await h.ask("Check Web", ctx)).status, "done");
  const logs = stderr.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("local.web:"));
  assert.equal(logs.length, 2);
  assert.match(logs[0]!, /^local\.web: task=search outcome=error ms=\d+\n$/);
  assert.match(logs[1]!, /^local\.web: task=fetch outcome=error ms=\d+\n$/);
  const result = h.results()[0]!.text;
  assert.match(result, /local__web__search/);
  assert.match(result, /local__web__fetch/);
  assert.match(result, /local__web__tools__switch/);
  assert.match(result, /OpenAI Codex conversation/);
  assert.match(result, /public Internet addresses/);
  assert.deepEqual(h.errors, []);
});

test("Defuddle can load content through an async extractor", async () => {
  const text = await markdown(defuddle, "<html><body></body></html>", "https://wiki.c2.com/?WikiWikiWeb",
    async () => Response.json({ text: "Retrieved from the wiki API." }));
  assert.match(text, /Retrieved from the wiki API/);
});

test("Codex search respects model limits, accepts a trailing slash and checks the actual endpoint", async () => {
  const provider = (await loadProvider("openai-codex"))!;
  const model = provider.getModels().find(m => m.api === "openai-codex-responses")!;
  const url = "https://example.org/";
  await assert.rejects(search({ completeSimple: async () => assert.fail("unexpected request") },
    { ...model, api: "openai-responses", baseUrl: "https://api.openai.com/v1" }, "example"), /OpenAI Codex/);
  const result = await search({
    async completeSimple(_, __, options) {
      assert.equal(options?.maxTokens, 1024);
      assert.throws(() => options!.onPayload!({}, { ...model, baseUrl: url }), /built-in/);
      assert.throws(() => options!.onPayload!({}, { ...model, provider: "other" }), /built-in/);
      const payload = await options!.onPayload!({ include: ["reasoning.encrypted_content"] }, model);
      assert.deepEqual((payload as { include: string[] }).include, ["reasoning.encrypted_content", "web_search_call.action.sources"]);
      for (const item of [{ type: "web_search_call", status: "completed" },
        { type: "message", content: [null, { annotations: [{ url }] }] }]) {
        await options!.onProviderStreamEvent!({ type: "response.output_item.done", item }, model);
      }
      return fauxAssistantMessage([fauxText("Found")], { stopReason: "length" });
    },
  }, { ...model, provider: "held", baseUrl: model.baseUrl + "/", maxTokens: 1024 }, "example");
  assert.match(result.answer, /^Found\n.*token limit/);
  assert.deepEqual(result.sources, [url]);
});

test("interleaved continuations reuse the three most recently read long pages", async () => {
  const calls: string[] = [];
  const fetch = pageReader(async url => {
    calls.push(url);
    return { url, text: "a".repeat(40_000) + url };
  });
  for (const url of ["a", "b", "c"]) await fetch(url);
  assert.equal((await fetch("a", 40_000)).text, "a");
  await fetch("d");
  await fetch("a", 40_000);
  await fetch("b", 40_000);
  assert.deepEqual(calls, ["a", "b", "c", "d", "b"]);
});

// Stub the socket, not read(): every hop still passes through publicAddress and redirect handling.
const origin = "http://1.1.1.1";
function transport(t: test.TestContext) {
  const requests: { method?: string; headers: http.RequestOptions["headers"]; body: string }[] = [];
  const responses: { statusCode: number; headers: http.IncomingHttpHeaders; body?: Buffer }[] = [];
  t.mock.method(http, "request", (_: URL, options: http.RequestOptions, respond: (res: Readable) => void) => {
    const request = { method: options.method, headers: options.headers, body: "" };
    requests.push(request);
    return new Writable({
      write(chunk, _, done) { request.body += chunk; done(); },
      final(done) {
        const { body, ...response } = responses.shift()!;
        respond(Object.assign(Readable.from(body ? [body] : []), response));
        done();
      },
    });
  });
  return { requests, responses };
}

test("redirects keep negotiation headers but never pass secrets or POST data across origins", async t => {
  const { requests, responses } = transport(t);
  const safe = { accept: "text/plain", "user-agent": "Pi-Roam" };
  const headers = { ...safe, authorization: "token", cookie: "session=1", "x-api-key": "key", "content-type": "text/plain" };
  for (const statusCode of [301, 302, 303, 307, 308]) {
    for (const cross of [true, false]) {
      const location = cross ? "http://1.0.0.1/next" : "/next";
      responses.push({ statusCode, headers: { location } }, { statusCode: 200, headers: {} });
      const result = await read(origin, { method: "post", headers, body: "private" });
      assert.equal(result.url, new URL(location, origin).href);
      const redirected = requests.at(-1)!;
      if (cross) assert.deepEqual(redirected, { method: "GET", headers: safe, body: "" });
      else if (statusCode < 307) {
        assert.equal(redirected.method, "GET");
        assert.equal(redirected.body, "");
        assert.deepEqual(redirected.headers, { ...safe, authorization: "token", cookie: "session=1", "x-api-key": "key" });
      } else assert.deepEqual(redirected, { method: "post", headers, body: "private" });
    }
  }
  responses.push({ statusCode: 302, headers: { location: "http://127.0.0.1" } });
  await assert.rejects(read(origin), /public Internet/);
});

test("decodes compressed non-UTF8 pages and bounds decompression", async t => {
  const { responses } = transport(t);
  for (const [encoding, compress] of Object.entries({ gzip: gzipSync, br: brotliCompressSync, deflate: deflateSync })) {
    responses.push({ statusCode: 200, headers: { "content-encoding": encoding, "content-type": 'text/plain; Charset="iso-8859-1"' },
      body: compress(Buffer.from("café", "latin1")) });
    assert.equal(await (await read(origin)).text(), "café");
  }
  responses.push({ statusCode: 200, headers: { "content-encoding": "gzip" }, body: gzipSync(Buffer.alloc(4_000_001)) });
  await assert.rejects(read(origin), { code: "ERR_BUFFER_TOO_LARGE" });
});
