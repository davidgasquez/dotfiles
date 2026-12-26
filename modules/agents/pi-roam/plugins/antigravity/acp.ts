import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { diff } from "node:util";
import type { Step } from "./plugin.ts";
import { agy } from "./cli.ts";
import { listenMcp, type McpTool, type Invoke } from "./mcp.ts";

interface Turn {
  cwd: string;
  sessionId?: string | undefined;
  model: string;
  effort?: string | undefined;
  text: string;
  systemPrompt?: string;
  signal: AbortSignal;
  tools?: { list: McpTool[]; invoke: Invoke };
  approve(detail: string, signal: AbortSignal): Promise<boolean | undefined>;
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
  agentCapabilities?: { sessionCapabilities?: { resume?: object }; mcpCapabilities?: { http?: boolean };
    _meta?: { antigravity?: { systemPrompt?: { append?: boolean } } } };
  sessionId?: string;
  configOptions?: Config[];
  stopReason?: string;
  usage?: TurnUsage;
};
type Edit = { type: "diff"; oldText?: string; newText: string };
type Params = {
  sessionId: string;
  attempt?: number;
  maxAttempts?: number;
  max_attempts?: number;
  update?: {
    sessionUpdate: string; content?: { type: string; text?: string } | Edit[]; title?: string; kind?: string;
    toolCallId?: string; status?: string; used?: number; size?: number;
    _meta?: { antigravity?: { turnUsage?: TurnUsage } };
  };
  toolCall?: { kind?: string; toolCallId?: string; title?: string; rawInput?: object; content?: unknown };
  options?: { kind: string; optionId: string; _meta?: { "agy.security.warning"?: object } }[];
};

// Only report known codes and counters. ACP diagnostic text can contain login URLs or credentials.
// Roam retries errors matching e.g. "rate limited" or "overloaded". A committed ACP turn cannot be replayed.
function failureReason(code: unknown) {
  switch (code) {
    case -31001: return "Request rate exceeded. Wait before sending another message.";
    case -32002: return "Could not resume. The Antigravity session is missing. Start a new conversation.";
    case -32003: return "Quota exceeded. Run agy usage or wait for the quota to reset.";
    case -32004: return "Antigravity is busy. Try again later.";
    case -32000: return "Authentication required. Run agy in a terminal to sign in.";
  }
  return `Request failed${Number.isSafeInteger(code) ? ` (${code})` : ""}. Check agy in a terminal.`;
}

function retryLabel({ attempt, max_attempts, maxAttempts = max_attempts }: Params) {
  if (!attempt || !Number.isSafeInteger(attempt) || attempt < 1) return "Antigravity is retrying";
  const total = maxAttempts && Number.isSafeInteger(maxAttempts) && maxAttempts >= attempt ? ` of ${maxAttempts}` : "";
  return `Antigravity is retrying (attempt ${attempt}${total})`;
}

// ACP sends complete before/after texts. Store only a small preview of changed lines.
function preview({ oldText = "", newText }: Edit) {
  if (typeof oldText !== "string" || typeof newText !== "string") return "";
  const before = oldText.split("\n", 2001), after = newText.split("\n", 2001);
  if (before.length + after.length > 2000 || oldText.length + newText.length > 128_000) return "See Changes for this edit.";
  return diff(before, after).flatMap(([op, line]) => op ? [(op === 1 ? "- " : "+ ") + line] : []).join("\n").slice(0, 4096);
}

function sessionUpdates(input: Turn, steps: Map<string, Step>) {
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
      const { toolCallId: id, status } = update;
      if (!id || typeof id !== "string") return;
      const previous = steps.get(id);
      if (!previous && steps.size >= 64) return;
      // agy labels both a read and a write "File <path>".
      const name = kind === "read" ? title?.replace(/^File /, "Read ") : kind === "edit" ? title?.replace(/^File /, "Edit ") : title;
      const label = (name || previous?.title || kind || "Tool").replace(/\s+/g, " ").trim().slice(0, 180);
      if (!previous) input.onActivity(label);
      const change = Array.isArray(content) && content.find(block => block?.type === "diff");
      steps.set(id, {
        title: label, status: status?.slice(0, 24) ?? previous?.status ?? "started",
        changes: change ? preview(change) : previous?.changes ?? "",
      });
    } else if (!Array.isArray(content) && content?.type === "text" && typeof content.text === "string") {
      if (sessionUpdate === "agent_message_chunk") input.onText(content.text);
      if (sessionUpdate === "agent_thought_chunk") input.onThought(content.text);
    }
  };
}

// Only explicit, unambiguous single-use grants. Never answer a question as permission.
export async function permission({ toolCall, options }: Params, approve: Turn["approve"], signal: AbortSignal) {
  const cancelled = { outcome: "cancelled" };
  const validId = (id: unknown) => typeof id === "string" && id.trim() && !id.startsWith("interaction_");
  if (!toolCall || !validId(toolCall.toolCallId) || (toolCall.kind !== undefined && !validId(toolCall.kind)) ||
      !Array.isArray(options) || options.some(o => !validId(o?.optionId)) ||
      new Set(options.map(o => o.optionId)).size !== options.length) return cancelled;
  const allow = options.filter(o => o.kind === "allow_once");
  const deny = options.filter(o => o.kind === "reject_once");
  const args = toolCall.rawInput ?? toolCall.content;
  if (allow.length !== 1 || deny.length !== 1 || !args || typeof args !== "object" || !Object.keys(args).length) return cancelled;
  const warning = allow[0]._meta?.["agy.security.warning"];
  const detail = [warning && JSON.stringify(warning), toolCall.title, JSON.stringify(args, null, 2)].filter(Boolean).join("\n");
  if (detail.length > 16_384 || /\p{Cf}/u.test(detail) || signal.aborted) return cancelled;
  const allowed = await approve(detail, signal);
  if (allowed === undefined || signal.aborted) return cancelled;
  return { outcome: "selected", optionId: (allowed ? allow : deny)[0].optionId };
}

export async function turn(input: Turn): Promise<Step[]> {
  const started = performance.now();
  let outcome: "success" | "cancelled" | "error" = "error";
  try {
    const steps = await runTurn(input);
    if (steps === "cancelled") {
      outcome = "cancelled";
      throw new Error("Antigravity cancelled the turn.");
    }
    outcome = "success";
    return steps;
  } finally {
    if (input.signal.aborted) outcome = "cancelled";
    const ms = Math.round(performance.now() - started);
    process.stderr.write(`david.antigravity: task=acp_turn outcome=${outcome} ms=${ms}\n`);
  }
}

// One child, one outstanding client request at a time. Server requests have their own ID space.
async function runTurn(input: Turn): Promise<Step[] | "cancelled"> {
  const { cwd } = input;
  const bridge = new AbortController();
  const signal = AbortSignal.any([input.signal, bridge.signal]);
  signal.throwIfAborted();
  const child = spawn(agy(), ["acp", "--sandbox"], { cwd, stdio: ["pipe", "pipe", "ignore"], detached: true });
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

  const steps = new Map<string, Step>();
  const observe = sessionUpdates(input, steps);
  let sessionId = input.sessionId;
  let id = 0;
  let pending: { method: string; resolve(result: Result): void } | undefined;
  const calls = new Set<Promise<unknown>>();
  let timer: NodeJS.Timeout;
  async function track<T>(call: Promise<T>) {
    calls.add(call);
    try { return await call; } finally { calls.delete(call); if (pending) timer.refresh(); }
  }
  function send(frame: object) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  }
  async function request(method: string, params: object) {
    signal.throwIfAborted();
    const { promise, resolve } = Promise.withResolvers<Result>();
    pending = { method, resolve };
    send({ id: ++id, method, params });
    timer = setTimeout(() => {
      if (calls.size) return timer.refresh(); // Waiting on Pi tools or a person, not a stalled CLI.
      fail(new Error(`agy ${method} timed out`));
    }, method === "session/prompt" ? 900_000 : 30_000);
    try {
      return await Promise.race([promise, failure]);
    } finally {
      clearTimeout(timer);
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
      if (frame.error) throw new Error(`agy ${method}: ${failureReason(frame.error.code)}`);
      if (!frame.result || typeof frame.result !== "object" || Array.isArray(frame.result)) {
        throw new Error("Invalid agy ACP result");
      }
      resolve(frame.result);
      return;
    }
    const params: Params = frame.params;
    const active = pending?.method === "session/prompt" && params?.sessionId === sessionId && !signal.aborted;
    if (active) timer.refresh();
    if (frame.id == null) {
      if (!active) return;
      if (frame.method === "_session/retrying") input.onActivity(retryLabel(params));
      if (frame.method === "session/update") observe(params.update);
    } else if (active && frame.method === "session/request_permission") {
      void track(permission(params, input.approve, signal)).then(outcome => {
        if (!signal.aborted && pending?.method === "session/prompt") send({ id: frame.id, result: { outcome } });
      }).catch(fail);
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

  try {
    const init = await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const caps = init.agentCapabilities;
    const { tools, systemPrompt: append } = input;
    if (init.protocolVersion !== 1 || !caps?.sessionCapabilities?.resume ||
        (tools && !caps.mcpCapabilities?.http) || (append && !caps._meta?.antigravity?.systemPrompt?.append)) {
      throw new Error("Update agy: ACP resume, HTTP MCP and prompt extensions are required.");
    }
    const server = tools?.list.length && await listenMcp(signal, tools.list, (...args) => {
      if (pending?.method !== "session/prompt") throw new Error("No active prompt");
      return track(tools.invoke(...args));
    });
    const session = await request(sessionId === undefined ? "session/new" : "session/resume", {
      cwd, sessionId, mcpServers: server ? [server] : [],
      ...(append && { _meta: { antigravity: { systemPrompt: { append } } } }),
    });
    if (sessionId !== undefined && session.sessionId !== undefined && sessionId !== session.sessionId) {
      throw new Error("agy resumed a different session");
    }
    sessionId ??= session.sessionId;
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("Missing agy session ID");

    // The effort choices depend on the model. Never reuse the previous model's list.
    let config = session.configOptions;
    for (const configId of ["model", "thought_level", "mode"]) {
      const option = config?.find(c => c.id === configId);
      const value = configId === "model" ? input.model : configId === "thought_level" ? input.effort :
        option?.options.some(o => o.value === "auto") ? "auto" : "default";
      if (!value) continue;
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
      case "end_turn": return [...steps.values()];
      case "max_tokens": throw new Error("Antigravity reached its response token limit.");
      case "max_turn_requests": throw new Error("Antigravity reached the request limit for this turn.");
      case "refusal": throw new Error("Antigravity declined the request.");
      case "cancelled": return "cancelled";
      default: throw new Error("Antigravity stopped unexpectedly. Check agy in a terminal.");
    }
  } finally {
    signal.removeEventListener("abort", abort);
    bridge.abort();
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
    if (calls.size) await Promise.race([Promise.allSettled(calls), delay(2_000, undefined, { ref: false })]);
  }
}
