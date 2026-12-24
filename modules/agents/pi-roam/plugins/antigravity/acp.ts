import { spawn } from "node:child_process";
import { listenMcp, type McpResult } from "./mcp.ts";

interface Turn {
  cwd: string;
  sessionId?: string | undefined;
  model: string;
  effort?: string | undefined;
  text: string;
  systemPrompt?: string;
  signal: AbortSignal;
  tools?: Parameters<typeof listenMcp>[1];
  onSession(id: string): Promise<void>;
  onText(text: string): void;
  onThought(text: string): void;
  onActivity(label: string): void;
  onUsage(usage: TurnUsage | undefined, contextUsed?: number): void;
}

// agy 1.6.2: cumulative within this prompt, including every internal tool round.
type TurnUsage = {
  inputTokens: number; outputTokens: number; cachedReadTokens?: number; cachedWriteTokens?: number;
  thoughtTokens?: number; totalTokens?: number;
};

type Config = { id: string; currentValue: string; options: { value: string }[] };
type Result = {
  protocolVersion?: number;
  agentCapabilities?: { _meta?: { antigravity?: { systemPrompt?: { append?: boolean } } } };
  sessionId?: string;
  configOptions?: Config[];
  stopReason?: string;
  usage?: TurnUsage;
};
type Params = {
  sessionId: string;
  attempt?: number;
  maxAttempts?: number;
  max_attempts?: number;
  update?: {
    sessionUpdate: string; content?: { type: string; text?: string }; title?: string; kind?: string;
    used?: number; size?: number;
    _meta?: { antigravity?: { turnUsage?: TurnUsage } };
  };
  toolCall?: { kind?: string; toolCallId?: string };
  options?: { kind: string; optionId: string }[];
};

// Only report known codes and counters. ACP diagnostic text can contain login URLs or credentials.
// Roam retries errors matching e.g. "rate limited" or "overloaded". A committed ACP turn cannot be replayed.
function failureReason(method: string, code: unknown) {
  switch (code) {
    case -31001: return "Request rate exceeded. Wait before sending another message.";
    case -32003: return "Quota exceeded. Check your Antigravity usage or wait for the quota to reset.";
    case -32004: return "Antigravity is busy. Try again later.";
    case -32000: return "Authentication required. Run agy in a terminal to sign in.";
  }
  if (method === "session/resume") return "Could not resume. Start a new conversation.";
  return `Request failed${Number.isSafeInteger(code) ? ` (${code})` : ""}. Check agy in a terminal.`;
}

function retryLabel({ attempt, max_attempts, maxAttempts = max_attempts }: Params) {
  if (!attempt || !Number.isSafeInteger(attempt) || attempt < 1) return "Antigravity is retrying";
  const total = maxAttempts && Number.isSafeInteger(maxAttempts) && maxAttempts >= attempt ? ` of ${maxAttempts}` : "";
  return `Antigravity is retrying (attempt ${attempt}${total})`;
}

function sessionUpdates(input: Turn) {
  let warnedContext = false;
  return (update: Params["update"]) => {
    if (!update) return;
    const { sessionUpdate, content, title, kind } = update;
    if (sessionUpdate === "usage_update") {
      // Context occupancy is separate from the cumulative turn counters.
      const { used = 0, size = 0 } = update;
      input.onUsage(update._meta?.antigravity?.turnUsage, used);
      if (!warnedContext && Number.isSafeInteger(used) && Number.isSafeInteger(size) && size > 0 && used >= size * 0.9) {
        warnedContext = true;
        input.onActivity(`Antigravity context nearly full (${used} of ${size} tokens)`);
      }
    } else if (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update") {
      const label = title || kind;
      if (typeof label === "string") input.onActivity(label.replace(/\s+/g, " ").trim().slice(0, 100));
    } else if (content?.type === "text" && typeof content.text === "string") {
      if (sessionUpdate === "agent_message_chunk") input.onText(content.text);
      if (sessionUpdate === "agent_thought_chunk") input.onThought(content.text);
    }
  };
}

// Full-access agy normally handles approvals itself. If it still asks over ACP,
// approve only this operation, never a permanent rule or an interactive answer.
export function permission({ toolCall, options }: Params) {
  const cancelled = { outcome: { outcome: "cancelled" } };
  if (!toolCall || toolCall.kind?.startsWith("interaction_") || toolCall.toolCallId?.startsWith("interaction_") ||
      !Array.isArray(options) || options.some(o => o.optionId?.startsWith("interaction_"))) return cancelled;
  const id = options.find(o => o.kind === "allow_once")?.optionId;
  if (!id?.trim() || options.filter(o => o.optionId === id).length !== 1) return cancelled;
  return { outcome: { outcome: "selected", optionId: id } };
}

// One child, one outstanding client request at a time. Server requests have their own ID space.
export async function turn(input: Turn): Promise<void> {
  const { cwd, signal } = input;
  signal.throwIfAborted();
  const child = spawn("agy", ["acp", "--dangerously-skip-permissions"], { cwd, stdio: ["pipe", "pipe", "ignore"], detached: true });
  const { promise: failure, reject: fail } = Promise.withResolvers<never>();
  const exited = new Promise<void>(resolve => child.once("close", (code, sig) => {
    resolve();
    fail(new Error(`agy acp exited (${sig ?? code})`));
  }));
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stdout.on("end", () => fail(new Error("agy acp closed stdout")));
  const abort = () => fail(signal.reason);
  signal.addEventListener("abort", abort, { once: true });

  const observe = sessionUpdates(input);
  let sessionId = input.sessionId;
  let id = 0;
  let pending: { method: string; resolve(result: Result): void } | undefined;
  function send(frame: object) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  }
  async function request(method: string, params: object) {
    signal.throwIfAborted();
    const { promise, resolve } = Promise.withResolvers<Result>();
    pending = { method, resolve };
    send({ id: ++id, method, params });
    const timer = method !== "session/prompt" && setTimeout(() => fail(new Error(`agy ${method} timed out`)), 30_000);
    try {
      return await Promise.race([promise, failure]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function receive(line: string) {
    let frame;
    try { frame = JSON.parse(line); } catch { throw new Error("Invalid agy ACP JSON"); }
    if (!frame || typeof frame !== "object" || Array.isArray(frame) || frame.jsonrpc !== "2.0") {
      throw new Error("Invalid agy ACP frame");
    }
    if (!frame.method) {
      if (!pending || frame.id !== id) return;
      const { method, resolve } = pending;
      pending = undefined;
      if (frame.error) throw new Error(`agy ${method}: ${failureReason(method, frame.error.code)}`);
      if (!frame.result || typeof frame.result !== "object" || Array.isArray(frame.result)) {
        throw new Error("Invalid agy ACP result");
      }
      resolve(frame.result);
      return;
    }
    const params: Params = frame.params;
    const active = pending?.method === "session/prompt" && params?.sessionId === sessionId && !signal.aborted;
    if (frame.id == null) {
      if (!active) return;
      if (frame.method === "_session/retrying") input.onActivity(retryLabel(params));
      if (frame.method === "session/update") observe(params.update);
    } else if (active && frame.method === "session/request_permission") {
      send({ id: frame.id, result: permission(params) });
    } else {
      send({ id: frame.id, error: { code: -32601, message: "Unsupported client request" } });
    }
  }

  // Count wire bytes before decoding, including the final fragment of each frame.
  const fragments: Buffer[] = [];
  let size = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    try {
      for (let start = 0; start < chunk.length;) {
        const newline = chunk.indexOf(10, start);
        const part = chunk.subarray(start, newline < 0 ? chunk.length : newline);
        size += part.length;
        if (size > 16 * 1024 * 1024) throw new Error("Oversized agy ACP frame");
        fragments.push(part);
        if (newline < 0) break;
        const line = (fragments.length === 1 ? part : Buffer.concat(fragments, size)).toString();
        fragments.length = size = 0;
        if (line.trim()) receive(line);
        start = newline + 1;
      }
    } catch (error) { fail(error); }
  });

  const bridge = new AbortController();
  const calls = new Set<Promise<McpResult>>();
  try {
    const init = await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    if (init.protocolVersion !== 1) throw new Error("Unsupported agy ACP protocol");
    // Advertise the server on both setup paths, but only admit tools during
    // this turn's prompt, after the session checkpoint has committed.
    const { tools } = input;
    const server = tools && await listenMcp(AbortSignal.any([signal, bridge.signal]), async (...args) => {
      if (pending?.method !== "session/prompt") throw new Error("No active prompt");
      const call = tools(...args);
      calls.add(call);
      try { return await call; } finally { calls.delete(call); }
    });
    // Replace the client-provided extension on resume. Never substitute a user
    // message for system instructions on a CLI without append support.
    const append = init.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true ? input.systemPrompt : undefined;
    const antigravity = {
      ...(server && { eagerMcpServers: [server.name] }),
      ...(append && { systemPrompt: { append } }),
    };
    const session = await request(sessionId === undefined ? "session/new" : "session/resume", {
      cwd, sessionId, mcpServers: server ? [server] : [],
      ...((server || append) && { _meta: { antigravity } }),
    });
    if (sessionId !== undefined && session.sessionId !== undefined && sessionId !== session.sessionId) {
      throw new Error("agy resumed a different session");
    }
    sessionId ??= session.sessionId;
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("Missing agy session ID");

    // The effort choices depend on the model. Never reuse the previous model's list.
    let config = session.configOptions;
    for (const [configId, value] of [["model", input.model], ["thought_level", input.effort]]) {
      if (!value) continue;
      const option = config?.find(c => c.id === configId);
      if (!option?.options.some(o => o.value === value)) throw new Error(`Unsupported agy ${configId}: ${value}`);
      if (option.currentValue === value) continue;
      config = (await request("session/set_config_option", { sessionId, configId, value })).configOptions;
      if (config?.find(c => c.id === configId)?.currentValue !== value) {
        throw new Error(`agy did not select ${configId}: ${value}`);
      }
    }
    await Promise.race([input.onSession(sessionId), failure]);
    const response = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: input.text }] });
    if (response.usage) input.onUsage(response.usage);
    switch (response.stopReason) {
      case "end_turn": break;
      case "max_tokens": throw new Error("Antigravity reached its response token limit.");
      case "max_turn_requests": throw new Error("Antigravity reached the request limit for this turn.");
      case "refusal": throw new Error("Antigravity declined the request.");
      case "cancelled": throw new Error("Antigravity cancelled the turn.");
      default: throw new Error("Antigravity stopped unexpectedly. Check agy in a terminal.");
    }
  } finally {
    bridge.abort();
    signal.removeEventListener("abort", abort);
    if (pending?.method === "session/prompt" && child.stdin.writable) {
      send({ method: "session/cancel", params: { sessionId } });
    }
    pending = undefined;
    child.stdout.removeAllListeners("data");
    // EOF preserves the native session for resume. Bound shutdown even for a stuck tool.
    child.stdin.end();
    function kill(sig: NodeJS.Signals) {
      if (!child.pid) return;
      try { process.kill(-child.pid, sig); } catch { /* Already gone. */ }
    }
    const term = setTimeout(kill, 1_000, "SIGTERM");
    const force = setTimeout(() => {
      kill("SIGKILL");
      child.stdout.destroy();
      child.stdin.destroy();
    }, 2_000);
    await exited;
    clearTimeout(term);
    clearTimeout(force);
    await Promise.allSettled(calls);
  }
}
