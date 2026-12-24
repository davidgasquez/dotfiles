import assert from "node:assert/strict";
import test from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { delegatedSession, render } from "../tools.ts";

const base = { taskId: 1, isError: false, diagnostics: [], details: { private: "UI only" } };

test("return nested values and diagnostics, never UI details", () => {
  const value = { names: ["Root", "Test"] };
  assert.deepEqual(render({ ...base, structured: true, structuredOutput: value }), {
    content: [{ type: "text", text: JSON.stringify(value) }], isError: false,
  });
  const failure = render({ ...base, isError: true, diagnostics: [{ severity: "error", message: "blocked" }] });
  assert.deepEqual(failure, { isError: true, content: [{ type: "text", text: "error: blocked" }] });
});

test("preserve native images, not arbitrary objects that look like images", () => {
  const image = { type: "image", mimeType: "image/png", data: "AAAA" };
  assert.deepEqual(render({ ...base, structuredOutput: image }).content, [image]);
  assert.deepEqual(render({ ...base, structured: true, structuredOutput: image }).content,
    [{ type: "text", text: JSON.stringify(image) }]);
});

test("only failed subagent outcomes become MCP errors, not successful replies containing error fields", () => {
  const output = (action: string, value: Record<string, string | { error: string }>) => render({
    ...base, structured: true, structuredOutput: value,
  }, `pi__subagents__tools__${action}`).isError;
  for (const action of ["spawn", "send"]) {
    assert.equal(output(action, { error: "Failed: model_error" }), true);
    assert.equal(output(action, { result: { error: "part of the requested data" } }), false);
    assert.equal(output(action, { text: "Failed: quoted text" }), false);
  }
  for (const state of ["failed", "stopped"]) assert.equal(output("answer", { state }), true);
  for (const state of ["idle", "working"]) assert.equal(output("answer", { state }), false);
  assert.equal(render({ ...base, structured: true, structuredOutput: { error: "data" } }, "other").isError, false);
});

test("only a successful outgoing agent-to-agent message grants a reply permission", () => {
  const session = ids.session("peer");
  const send = "pi__agent_to_agent__messages__send";
  const ok = { isError: false, structured: true as const, structuredOutput: { as: "message" } };
  assert.equal(delegatedSession(send, { session, message: "hi" }, ok), session);
  assert.equal(delegatedSession(send, { session, message: "hi" }, { ...ok, structuredOutput: { as: "reply" } }), undefined);
  assert.equal(delegatedSession(send, { session, message: "hi" }, { ...ok, isError: true }), undefined);
  assert.equal(delegatedSession(send, { session, message: "hi" }, { isError: false, structuredOutput: { as: "message" } }), undefined);
  assert.equal(delegatedSession(send, { session: "", message: "hi" }, ok), undefined);
  assert.equal(delegatedSession("pi__agent_to_agent__messages__answer", { session }, ok), undefined);
});
