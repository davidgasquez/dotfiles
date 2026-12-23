import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, loadProvider, normalizeContext } from "@earendil-works/pi-roam/v1/worker";
import { pageReader } from "../runner.ts";
import { read, markdown, publicAddress } from "../fetch.ts";
import { search } from "../search.ts";

test("search sends only the query through pi-ai and requires evidence from the hosted tool", async () => {
  const provider = (await loadProvider("openai"))!;
  const model = provider.getModels().find(m => m.id === "gpt-6.3-astra")!;
  const url = "https://pi.dev/roam";
  const message = { type: "message", id: "msg_1", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: "Pi Roam", annotations: [{ type: "url_citation", url }] }] };
  const item = { type: "web_search_call", status: "completed", id: "ws_1", action: { type: "search", sources: [{ url }] } };
  const run = (output: unknown[]) => search({
    completeSimple: (selected, transcript, options) => provider.streamSimple(selected, normalizeContext(transcript), {
      ...options, apiKey: "sk-dummy",
      async fetch(_, init) {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.store, false);
        assert.deepEqual(body.tools, [{ type: "web_search" }]);
        assert.equal(body.tool_choice, "required");
        assert.ok(body.include.includes("web_search_call.action.sources"));
        assert.equal(transcript.messages.length, 1);
        assert.equal(transcript.messages[0]?.content, "Pi Roam");
        // Like ChatGPT sign-in, deliver items individually, not in the final event.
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

test("offsets reassemble one snapshot without markers or broken emoji; offset zero refreshes", async () => {
  const url = "https://example.org/";
  const exact = "a".repeat(40_000);
  const text = exact + "b".repeat(39_999) + "🌍 end";
  let calls = 0;
  const fetch = pageReader(async () => ({ url, text: ++calls === 1 ? text : exact }));
  const first = await fetch(url);
  assert.equal(first.nextOffset, 40_000);
  const second = await fetch(url, first.nextOffset);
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
  const code = `text(await api("local__web"));
    try { await tools.local__web__search({query:"example"}); } catch (e) { text(String(e)); }
    try { await tools.local__web__fetch({url:"http://127.1/"}); } catch (e) { text(String(e)); }`;
  h.respond([fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("Done")])]);
  assert.equal((await h.ask("Check Web", ctx)).status, "done");
  const result = h.results()[0]!.text;
  assert.match(result, /local__web__search/);
  assert.match(result, /local__web__fetch/);
  assert.match(result, /direct OpenAI conversation/);
  assert.match(result, /public Internet addresses/);
  assert.deepEqual(h.errors, []);
});

test("Defuddle can load content through an async extractor", async () => {
  const text = await markdown(defuddle, "<html><body></body></html>", "https://wiki.c2.com/?WikiWikiWeb",
    async () => Response.json({ text: "Retrieved from the wiki API." }));
  assert.match(text, /Retrieved from the wiki API/);
});
