// Who asks to sign in: an agent's own description, at the address that is its id (an OAuth Client ID Metadata
// Document). Anyone can name an address here, so it is read as a stranger's: at public addresses only, no redirects,
// small and soon.
import { lookup } from "node:dns";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

export type Client = {
  /** Its id, the address of its description. */
  readonly id: string;
  /** What it calls itself. Nothing proves it; the id's host is what is known. */
  readonly name: string;
  readonly redirects: readonly string[];
};

const TIMEOUT_MS = 5_000;
const TEXT_MAX = 64 * 1024;

/** This computer, its networks and what is no single host. 198.18.0.0/15 is left out: local proxies answer with it. */
const inside4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["224.0.0.0", 3],
] as const)
  inside4.addSubnet(net, bits, "ipv4");
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");

export const isPublic = (address: string): boolean =>
  isIP(address) === 6 ? global6.check(address, "ipv6") : isIP(address) === 4 && !inside4.check(address, "ipv4");

/** Resolves for the connection itself, so what was checked is what is connected to. */
const publicLookup: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }, (error, found) => {
    const open = error === null ? found.filter(({ address }) => isPublic(address)) : [];
    const [first] = open;
    if (first === undefined) done(error ?? new Error(`${host} has no public address`), "");
    else if (options.all) done(null, open);
    else done(null, first.address, first.family);
  });
};

/** Reads the client whose id is `id`; throws, saying why, when it is none. */
export async function readClient(id: string): Promise<Client> {
  if (!/^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]+\/)?client\.json$/.test(id))
    throw new Error("Expected a ChatGPT client");
  const url = URL.canParse(id) ? new URL(id) : undefined;
  if (url === undefined || url.href !== id || url.protocol !== "https:" || url.pathname === "/")
    throw new Error("the client id is not the https address of a document");
  if (url.username !== "" || url.password !== "" || url.hash !== "" || isIP(url.hostname.replace(/[[\]]/g, "")) !== 0)
    throw new Error("the client id's address has parts it may not have");
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const headers = { Accept: "application/json", "User-Agent": "pi-roam-delegates" };
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    // No agent: a connection kept from elsewhere would skip the lookup.
    https.get(url, { agent: false, headers, lookup: publicLookup, signal }, resolve).once("error", reject);
  });
  let text = "";
  try {
    if (response.statusCode !== 200) throw new Error(`the client's document answered ${response.statusCode}`);
    response.setEncoding("utf8");
    for await (const chunk of response) {
      text += chunk;
      if (text.length > TEXT_MAX) throw new Error("the client's document is too large");
    }
  } finally {
    response.destroy();
  }
  const document: unknown = JSON.parse(text);
  const { client_id, client_name, redirect_uris } = (document ?? {}) as Record<string, unknown>;
  if (client_id !== id) throw new Error("the client's document names another client id");
  if (!Array.isArray(redirect_uris) || !redirect_uris.every(each => typeof each === "string"))
    throw new Error("the client's document has no redirect_uris");
  return { id, name: typeof client_name === "string" ? client_name : url.host, redirects: redirect_uris };
}

/** Require both a documented ChatGPT callback and an exact match in its client metadata. */
export function mayReturnTo(client: Client, redirect: string): boolean {
  return (
    /^https:\/\/chatgpt\.com\/(?:connector\/oauth\/[A-Za-z0-9_-]+|connector_platform_oauth_redirect)$/.test(redirect) &&
    client.redirects.includes(redirect)
  );
}
