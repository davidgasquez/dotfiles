// An outside agent's side of the sign-in, as OAuth describes it, and the owner's browser on the sign-in page. The
// agent's own description is served here in place of the network.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import https from "node:https";
import { Readable } from "node:stream";
import { mock } from "node:test";
import { MCP_PATH } from "../plugin.ts";
import type { Json } from "./mcp.ts";

export const CLIENT = "https://chatgpt.com/oauth/client.json";
export const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const DOCUMENT = { client_id: CLIENT, client_name: "An <agent>", redirect_uris: [REDIRECT, "http://127.0.0.1/back"] };

/** Answers `CLIENT` with `document`, and any other address with 404; the plugin reads them with `https.get`. */
export function describeAgent(document: object = DOCUMENT): void {
  mock.restoreAll();
  mock.method(https, "get", (url: URL, _options: unknown, answered: (response: unknown) => void) => {
    const found = url.href === CLIENT;
    answered(Object.assign(Readable.from([JSON.stringify(document)]), { statusCode: found ? 200 : 404 }));
    return { once: () => undefined };
  });
}

export type Tokens = { readonly access: string; readonly refresh: string };
type Fields = Readonly<Record<string, string | undefined>>;
const form = (fields: Fields) =>
  new URLSearchParams(Object.entries(fields).filter((each): each is [string, string] => each[1] !== undefined));

export function agent(port: number) {
  const origin = `http://127.0.0.1:${port}`;
  const verifier = randomBytes(32).toString("base64url");
  const page = `${origin}${MCP_PATH}/authorize`;
  const resource = `${origin}${MCP_PATH}`;
  const asks: Fields = {
    response_type: "code",
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "st&te",
    resource,
  };
  /** Opens the page as the agent's link does, or sends its form as the browser does; `change` replaces what is asked. */
  const visit = async (sends?: Fields, change: Fields = {}) => {
    const response = await fetch(`${page}?${form({ ...asks, ...change })}`, {
      redirect: "manual",
      headers:
        sends === undefined
          ? { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }
          : { origin, "sec-fetch-site": "same-origin" },
      ...(sends === undefined ? {} : { method: "POST", body: form(sends) }),
    });
    return { status: response.status, headers: response.headers, text: await response.text() };
  };
  /** Enters `code` on the page and answers what the browser brings back to the agent. */
  const enter = async (code: string, change?: Fields): Promise<URLSearchParams> => {
    const { status, headers } = await visit({ code }, change);
    assert.equal(status, 303);
    return new URL(headers.get("location")!).searchParams;
  };
  const token = async (fields: Fields): Promise<{ status: number; body: Json }> => {
    const body = form({ client_id: CLIENT, resource, ...fields });
    const response = await fetch(`${origin}${MCP_PATH}/token`, { method: "POST", body });
    return { status: response.status, body: await response.json() };
  };
  const exchange = (code: string, change: Fields = {}) =>
    token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier, ...change });
  const refresh = (refresh_token: string, change: Fields = {}) =>
    token({ grant_type: "refresh_token", refresh_token, ...change });
  return {
    origin,
    visit,
    enter,
    exchange,
    refresh,
    /** The whole way, from the owner's code to tokens. */
    signIn: async (code: string): Promise<Tokens> => {
      const { status, body } = await exchange((await enter(code)).get("code")!);
      assert.equal(status, 200, JSON.stringify(body));
      return { access: body.access_token, refresh: body.refresh_token };
    },
  };
}
