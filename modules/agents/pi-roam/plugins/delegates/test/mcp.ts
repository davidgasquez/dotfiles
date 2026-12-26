// A plain MCP client for the tests: what a delegate sends over HTTP, nothing of Roam's.
import assert from "node:assert/strict";
import { MCP_PATH } from "../plugin.ts";

// biome-ignore lint/suspicious/noExplicitAny: a tool's JSON answer, which each case's assertions check.
export type Json = any;
export type Reply = { readonly status: number; readonly body: Json };
export type Change = Readonly<Record<string, string | undefined>>;
export type Mcp = {
  /** Sends as a client before MCP 2026-07-28 does. */
  post(method: string, params?: unknown, id?: number | null): Promise<Reply>;
  /** Sends as a client of MCP 2026-07-28 does; `change` replaces headers and `_meta` fields, undefined leaves one out. */
  modern(method: string, params?: { name?: string; arguments?: unknown }, change?: Change): Promise<Reply>;
  /** Calls a tool and answers its structured result; a refusal fails the test. */
  call(name: string, args?: unknown): Promise<Json>;
  /** Calls a tool that must refuse; answers its words. */
  refused(name: string, args?: unknown): Promise<string>;
};

export function mcp(port: number, token: string | undefined): Mcp {
  const send = async (message: object, headers: Record<string, string> = {}): Promise<Reply> => {
    const response = await fetch(`http://127.0.0.1:${port}${MCP_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
    const text = await response.text();
    return { status: response.status, body: text.startsWith("{") ? JSON.parse(text) : text };
  };
  const post: Mcp["post"] = (method, params = {}, id = 1) => send({ ...(id === null ? {} : { id }), method, params });
  const modern: Mcp["modern"] = (method, params = {}, change = {}) => {
    const fields: Json = {
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      "mcp-name": params.name,
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
      ...change,
    };
    const kept = Object.entries(fields).filter(([, value]) => value !== undefined);
    const pick = (meta: boolean) => Object.fromEntries(kept.filter(([key]) => key.includes("/") === meta));
    return send({ id: 1, method, params: { ...params, _meta: pick(true) } }, pick(false) as Record<string, string>);
  };
  const raw = async (name: string, args: unknown) => {
    const { status, body } = await post("tools/call", { name, arguments: args });
    assert.equal(status, 200);
    assert.ok(body.result, JSON.stringify(body));
    return body.result;
  };
  return {
    post,
    modern,
    call: async (name, args = {}) => {
      const result = await raw(name, args);
      assert.notEqual(result.isError, true, `${name}: ${result.content[0].text}`);
      return result.structuredContent;
    },
    refused: async (name, args = {}) => {
      const result = await raw(name, args);
      assert.equal(result.isError, true, `${name} was not refused: ${JSON.stringify(result)}`);
      return result.content[0].text;
    },
  };
}
