import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { createRequire } from "node:module";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

const limit = 4_000_000;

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

// Never forward extractor credentials, custom headers or a body to a new origin,
// even for redirects that ordinarily preserve POST (307/308).
function redirect(init: RequestInit, status: number, crossOrigin: boolean): RequestInit {
  const method = (init.method ?? "GET").toUpperCase();
  if (!crossOrigin && status !== 303 && !(method === "POST" && (status === 301 || status === 302))) return init;
  const headers = new Headers(init.headers);
  if (crossOrigin) {
    for (const key of [...headers.keys()]) {
      if (key !== "user-agent" && key !== "accept") headers.delete(key);
    }
  } else {
    for (const key of ["content-length", "content-type", "content-encoding", "content-language", "content-location", "transfer-encoding"]) headers.delete(key);
  }
  return { headers, signal: init.signal, method: method === "HEAD" ? "HEAD" : "GET" };
}

// Bound both wire bytes and decompressed bytes in the isolated reader process.
function decode(bytes: Buffer<ArrayBuffer>, encoding = "") {
  const options = { maxOutputLength: limit };
  switch (encoding.trim().toLowerCase()) {
    case "": case "identity": return bytes;
    case "gzip": case "x-gzip": return gunzipSync(bytes, options);
    case "br": return brotliDecompressSync(bytes, options);
    case "deflate": return inflateSync(bytes, options);
    default: throw new Error(`Unsupported Content-Encoding: ${encoding}`);
  }
}

// Use the same public-only transport for the page and Defuddle's own API requests.
export async function read(input: string, init: RequestInit = {}) {
  let url = new URL(input);
  for (let hop = 0; hop <= 5; hop++) {
    const res = await open(url, init);
    try {
      const status = res.statusCode!;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        const next = new URL(res.headers.location, url);
        init = redirect(init, status, next.origin !== url.origin);
        url = next;
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`HTTP ${status} from ${url.hostname}`);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of res) {
        size += chunk.length;
        if (size > limit) throw new Error("Page exceeds 4 MB.");
        chunks.push(chunk);
      }
      const type = res.headers["content-type"] ?? "";
      const bytes = decode(Buffer.concat(chunks), res.headers["content-encoding"]);
      // Response.text() always assumes UTF-8. Transcode declared legacy charsets first.
      const charset = /;\s*charset\s*=\s*["']?([^\s;"']+)/i.exec(type)?.[1];
      const response = new Response(charset ? new TextDecoder(charset).decode(bytes) : bytes, {
        headers: { "content-type": charset ? `${type.split(";")[0]}; charset=utf-8` : type },
      });
      return Object.defineProperty(response, "url", { value: url.href });
    } finally { res.destroy(); }
  }
  throw new Error("Too many redirects.");
}

export async function markdown(dir: string, html: string, url: string, fetch = read): Promise<string> {
  const require = createRequire(`${dir}/dist/node.js`);
  const { Defuddle } = require("./node.js");
  const { parseLinkedomHTML } = require("./utils/linkedom-compat.js");
  return (await Defuddle(parseLinkedomHTML(html, url), url, { markdown: true, fetch })).content;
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
  if (text.length > limit) throw new Error("Extracted page exceeds 4 million characters.");
  return { url, text };
}

if (import.meta.main) {
  const result = await page(process.argv[2]!, process.argv[3]!).catch(error => ({
    error: (error instanceof Error ? error.message : String(error ?? "")) || "Page extraction failed.",
  }));
  process.stdout.write(JSON.stringify(result));
}
