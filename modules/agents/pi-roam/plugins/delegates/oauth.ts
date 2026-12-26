// ChatGPT OAuth with CIMD and PKCE. Adapted from KthKuang/pi-roam-delegates (MIT, see LICENSE).
import { reportWarning } from "@earendil-works/pi-roam/v1";
import type { HttpRequest, HttpResponse, HttpRoute, HttpRouteOptions } from "@earendil-works/pi-roam/v1/server";
import { type Client, mayReturnTo, readClient } from "./client.ts";
import { MCP_PATH } from "./plugin.ts";
import { notePage, signInPage } from "./sign-in-page.ts";
import { Auth } from "./auth.ts";

const ISSUER_PATH = MCP_PATH;
const RESOURCE_PATH = `${MCP_PATH}/oauth-protected-resource`;
const AUTHORIZE_PATH = `${MCP_PATH}/authorize`;
const TOKEN_PATH = `${MCP_PATH}/token`;
/**
 * Where RFC 8414 puts this issuer's metadata: the one route outside `/x/`. Without it Roam answers
 * there with its page, which clients take for broken metadata instead of looking further.
 */
const METADATA_PATH = `/.well-known/oauth-authorization-server${ISSUER_PATH}`;
const FORM_MAX = 16 * 1024;

/** The answer to an MCP request no token of ours signs in: where to get one. */
export function unauthorized(request: HttpRequest): HttpResponse {
  const wrong = request.headers.has("authorization") ? ', error="invalid_token"' : "";
  return {
    kind: "error",
    status: 401,
    headers: { "WWW-Authenticate": `Bearer resource_metadata="${request.origin}${RESOURCE_PATH}"${wrong}` },
  };
}

const resource: HttpRoute = async ({ origin }) => ({
  kind: "json",
  value: {
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [`${origin}${ISSUER_PATH}`],
    bearer_methods_supported: ["header"],
    resource_name: "Pi Roam",
  },
});

const metadata: HttpRoute = async ({ origin }) => ({
  kind: "json",
  value: {
    issuer: `${origin}${ISSUER_PATH}`,
    authorization_endpoint: `${origin}${AUTHORIZE_PATH}`,
    token_endpoint: `${origin}${TOKEN_PATH}`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  },
});

/** Whether `asked`, a request's `resource`, is the one thing tokens from here open; clients before 2025-06 send none. */
const isOurs = ({ origin }: HttpRequest, asked: string | null): boolean =>
  asked === null || (URL.canParse(asked) && new URL(asked).href === `${origin}${MCP_PATH}`);

async function formOf(request: HttpRequest): Promise<URLSearchParams> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request.body(FORM_MAX)) chunks.push(chunk);
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/**
 * The sign-in page (GET) and its form (POST to the same address, so both check the same request). A bad request is
 * told to the person, never sent back to the agent: until the owner enters a code, nothing vouches for its address.
 */
const authorize: HttpRoute = async (request, ctx) => {
  const store = await ctx.get(Auth, {});
  // Also what keeps strangers from having this Pi read addresses of their choice at any time.
  if (!(await store.pairing({}, ctx)))
    return notePage(
      request,
      "No code is waiting",
      "In Pi, open Settings → This Pi → Delegates and connect a delegate, or get a new code for one. Then reload this page.",
    );
  const asked = (name: string) => request.query.get(name);
  let client: Client;
  try {
    client = await readClient(asked("client_id") ?? "");
  } catch {
    reportWarning("delegates: could not verify ChatGPT metadata", ctx);
    return notePage(request, "Pi can’t tell who is asking", "The agent’s description of itself could not be read.");
  }
  const redirect = asked("redirect_uri") ?? "";
  const challenge = asked("code_challenge") ?? "";
  if (
    !mayReturnTo(client, redirect) ||
    asked("response_type") !== "code" ||
    asked("code_challenge_method") !== "S256" ||
    !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
    !isOurs(request, asked("resource"))
  )
    return notePage(request, "This request can’t be used", "The agent asked for something this Pi doesn’t offer.");
  if (request.method !== "POST") return signInPage(request, client, redirect, false);

  const back = (answer: Record<string, string>): HttpResponse => {
    const to = new URL(redirect);
    const state = asked("state");
    const all = { ...answer, ...(state === null ? {} : { state }), iss: `${request.origin}${ISSUER_PATH}` };
    for (const [name, value] of Object.entries(all)) to.searchParams.set(name, value);
    return { kind: "redirect", status: 303, to: to.href };
  };
  const form = await formOf(request);
  if (form.get("answer") === "cancel") return back({ error: "access_denied" });
  const code = await store.authorize(
    { origin: request.origin, code: form.get("code") ?? "", client: client.id, redirect, challenge },
    ctx,
  );
  return code === null ? signInPage(request, client, redirect, true) : back({ code });
};

const token: HttpRoute = async (request, ctx) => {
  const refused = (error: string): HttpResponse => ({ kind: "json", status: 400, value: { error } });
  const form = await formOf(request);
  const sent = (name: string) => form.get(name) ?? "";
  if (!isOurs(request, form.get("resource"))) return refused("invalid_target");
  const store = await ctx.get(Auth, {});
  const client = sent("client_id");
  const grant = sent("grant_type");
  if (grant !== "authorization_code" && grant !== "refresh_token") return refused("unsupported_grant_type");
  const tokens =
    grant === "refresh_token"
      ? await store.refresh({ token: sent("refresh_token"), client, origin: request.origin }, ctx)
      : await store.exchange(
          {
            code: sent("code"),
            client,
            origin: request.origin,
            redirect: sent("redirect_uri"),
            verifier: sent("code_verifier"),
          },
          ctx,
        );
  if (tokens === null) return refused("invalid_grant");
  return {
    kind: "json",
    headers: { "Cache-Control": "no-store", Pragma: "no-cache" },
    value: {
      access_token: tokens.access,
      token_type: "Bearer",
      expires_in: tokens.seconds,
      refresh_token: tokens.refresh,
    },
  };
};

/** For anyone, but never through a relay: its tokens would not count (`server.ts`). */
const open = (handler: HttpRoute): HttpRouteOptions => ({
  public: true,
  handler: async (request, ctx) =>
    request.provenance.kind === "relayed" ? { kind: "error", status: 403 } : handler(request, ctx),
});

export const oauthRoutes: Readonly<Record<string, HttpRouteOptions>> = {
  [`GET ${RESOURCE_PATH}`]: open(resource),
  [`GET ${METADATA_PATH}`]: open(metadata),
  [`GET ${AUTHORIZE_PATH}`]: open(authorize),
  [`POST ${AUTHORIZE_PATH}`]: open(authorize),
  [`POST ${TOKEN_PATH}`]: open(token),
};
