import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export type McpServer = { type: "http"; name: string; url: string; headers: { name: string; value: string }[] };
export type McpResult = {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: boolean;
};

const tools = [
  {
    name: "tool_search",
    description: "Discover tools available in this Pi Roam session for workspaces, things (documents, settings and more), " +
      "plugins, memory and other agents. Leave query empty for a namespace overview, search by keywords, " +
      "or give an exact tool name or namespace for input schemas.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "tool_call",
    description: "Run a Pi Roam tool in this session. Use the exact name from tool_search and pass arguments " +
      "matching its schema, or {} for no arguments.",
    inputSchema: {
      type: "object", properties: { name: { type: "string", minLength: 1 }, arguments: { type: "object" } },
      required: ["name", "arguments"], additionalProperties: false,
    },
  },
];

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validId(id: unknown): id is string | number {
  return typeof id === "string" || Number.isSafeInteger(id);
}

function validArgs(name: unknown, args: Record<string, unknown>): name is "tool_search" | "tool_call" {
  if (name === "tool_search") {
    return Object.keys(args).every(key => key === "query") && (args.query === undefined || typeof args.query === "string");
  }
  return name === "tool_call" && Object.keys(args).length === 2 &&
    typeof args.name === "string" && !!args.name.trim() && object(args.arguments);
}

const maxBytes = 1024 * 1024;
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];

export async function listenMcp(
  signal: AbortSignal,
  call: (name: "tool_search" | "tool_call", args: Record<string, unknown>, signal: AbortSignal) => Promise<McpResult>,
): Promise<McpServer> {
  signal.throwIfAborted();
  const auth = Buffer.from(`Bearer ${randomBytes(32).toString("base64url")}`);
  const pending = new Map<string | number, AbortController>();
  let host: string | undefined;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const { headers } = req;
    if (!host || headers.origin !== undefined || headers.host !== host) return res.writeHead(403).end();
    const supplied = Buffer.from(headers.authorization ?? "");
    if (supplied.length !== auth.length || !timingSafeEqual(supplied, auth)) {
      return res.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
    }
    if (req.url !== "/mcp") return res.writeHead(404).end();
    if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }).end();
    if (headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return res.writeHead(415).end();

    const oversized = () => res.writeHead(413, { Connection: "close" }).end();
    if (Number(headers["content-length"]) > maxBytes) return oversized();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxBytes) return oversized();
      chunks.push(chunk);
    }
    if (signal.aborted || req.signal.aborted) return;

    const json = (body: object) => res.writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", ...body }));
    let frame: unknown;
    try { frame = JSON.parse(Buffer.concat(chunks).toString()); } catch {
      return json({ id: null, error: { code: -32700, message: "Parse error" } });
    }
    if (!object(frame) || frame.jsonrpc !== "2.0" || typeof frame.method !== "string" ||
        (frame.id !== undefined && !validId(frame.id))) {
      return json({ id: null, error: { code: -32600, message: "Invalid request" } });
    }
    const { id, method, params = {} } = frame;
    if (id === undefined) {
      if (method === "notifications/cancelled" && object(params) && validId(params.requestId)) {
        pending.get(params.requestId)?.abort();
      }
      return res.writeHead(202).end();
    }
    const error = (code: number, message: string) => json({ id, error: { code, message } });
    const reply = (result: object) => json({ id, result });
    if (!object(params)) return error(-32602, "Invalid params");
    switch (method) {
      case "initialize":
        return reply({
          protocolVersion: versions.find(v => v === params.protocolVersion) ?? versions[0],
          capabilities: { tools: {} }, serverInfo: { name: "pi-roam", version: "0.1.0" },
        });
      case "ping": return reply({});
      case "tools/list": return reply({ tools });
      case "tools/call": break;
      default: return error(-32601, "Method not found");
    }

    const { name, arguments: args = {} } = params;
    if (!object(args) || !validArgs(name, args)) return error(-32602, "Invalid tool name or arguments");
    if (pending.has(id)) return error(-32600, "Duplicate request ID");
    const controller = new AbortController();
    // Acknowledge protocol cancellation even if the tool takes time to stop.
    controller.signal.onabort = () => { if (!res.destroyed) res.writeHead(202).end(); };
    const active = AbortSignal.any([signal, req.signal, controller.signal]);
    pending.set(id, controller);
    try {
      const result = await call(name, args, active);
      if (!active.aborted) return reply(result);
    } catch {
      if (!active.aborted) return error(-32603, "Pi Roam tool failed");
    } finally { pending.delete(id); }
  }

  const server = createServer({ joinDuplicateHeaders: true, requestTimeout: 30_000 }, (req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  server.maxConnections = 32;
  server.maxHeadersCount = 0; // Keep the HTTP byte limit, but never silently drop an Origin or duplicate Host.
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  if (signal.aborted) {
    close();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", close, { once: true });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing MCP listener address");
  host = `${address.address}:${address.port}`;
  return { type: "http", name: "pi-roam", url: `http://${host}/mcp`, headers: [{ name: "Authorization", value: auth.toString() }] };
}
