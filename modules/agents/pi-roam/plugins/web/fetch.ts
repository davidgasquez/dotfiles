import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { createRequire } from "node:module";

const blocked = new BlockList();
for (const range of ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16",
  "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
  "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"]) {
  const [ip, bits] = range.split("/");
  blocked.addSubnet(ip!, Number(bits), isIPv4(ip!) ? "ipv4" : "ipv6");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function publicAddress(ip: string) {
  return isIPv4(ip) ? !blocked.check(ip) : globalV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

// Resolve once per hop, pin the connection to that answer and keep the original
// hostname for the Host header and TLS verification. No proxy or pooled socket.
async function open(url: URL, init: RequestInit) {
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Expected a public HTTP(S) URL without credentials.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(host, { all: true, order: "ipv4first" });
  const target = addresses.find(a => publicAddress(a.address));
  if (!target) throw new Error("Only public Internet addresses are allowed.");
  const client = url.protocol === "https:" ? https : http;
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    client.request(url, {
      agent: false, signal: init.signal ?? undefined, method: init.method, family: target.family,
      lookup: (_name, _options, done) => done(null, target.address, target.family),
      headers: Object.fromEntries(new Headers(init.headers)),
    }, resolve).on("error", reject).end(init.body);
  });
}

// Use the same public-only transport for the page and Defuddle's own API requests.
export async function read(input: string, init: RequestInit = {}) {
  let url = new URL(input);
  for (let hop = 0; hop <= 5; hop++) {
    const res = await open(url, init);
    try {
      const status = res.statusCode!;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        url = new URL(res.headers.location, url);
        if (status === 303 || (init.method === "POST" && (status === 301 || status === 302))) init = { signal: init.signal };
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`HTTP ${status} from ${url.hostname}`);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of res) {
        size += chunk.length;
        if (size > 4_000_000) throw new Error("Page exceeds 4 MB.");
        chunks.push(chunk);
      }
      const type = res.headers["content-type"] ?? "";
      const response = new Response(Buffer.concat(chunks), { headers: { "content-type": type } });
      return Object.defineProperty(response, "url", { value: url.href });
    } finally { res.destroy(); }
  }
  throw new Error("Too many redirects.");
}

export async function markdown(dir: string, html: string, url: string, fetch = read): Promise<string> {
  const { Defuddle } = createRequire(import.meta.url)(`${dir}/dist/node.js`);
  return (await Defuddle(html, url, { markdown: true, fetch })).content;
}

async function page(dir: string, input: string) {
  const response = await read(input, { headers: {
    "User-Agent": "Pi-Roam/1.0", Accept: "text/markdown, text/html, text/plain, application/json",
  } });
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  const html = type === "text/html" || type === "application/xhtml+xml";
  if (!html && !type.startsWith("text/") && !/[/+](json|xml)$/.test(type)) {
    throw new Error(`Expected a text page, got ${type || "unknown content"}.`);
  }
  const url = response.url;
  const body = await response.text();
  const text = (html ? await markdown(dir, body, url) : body).trim();
  if (!text) throw new Error("No readable content.");
  return { url, text };
}

if (import.meta.main) {
  const result = await page(process.argv[2]!, process.argv[3]!).catch(error => ({ error: error.message }));
  process.stdout.write(JSON.stringify(result));
}
