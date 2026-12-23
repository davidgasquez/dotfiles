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
  permission(request: { title: string; detail: string }): Promise<boolean>;
}

type Config = { id: string; currentValue: string; options: { value: string }[] };
type Result = {
  protocolVersion?: number;
  agentCapabilities?: { _meta?: { antigravity?: { systemPrompt?: { append?: boolean } } } };
  sessionId?: string;
  configOptions?: Config[];
  stopReason?: string;
};
type Params = {
  sessionId: string;
  update?: { sessionUpdate: string; content?: { type: string; text?: string }; title?: string; kind?: string };
  toolCall?: { name?: string; kind?: string; title?: string; args?: unknown; rawInput?: unknown; content?: unknown };
  options?: { kind: string; optionId: string }[];
};

function observe(input: Turn, update: Params["update"]) {
  if (!update) return;
  const { sessionUpdate, content, title, kind } = update;
  if (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update") {
    const label = title || kind;
    if (typeof label === "string") input.onActivity(label.replace(/\s+/g, " ").trim().slice(0, 100));
  } else if (content?.type === "text" && typeof content.text === "string") {
    if (sessionUpdate === "agent_message_chunk") input.onText(content.text);
    if (sessionUpdate === "agent_thought_chunk") input.onThought(content.text);
  }
}

// agy includes a display-only toolSummary in both argument objects. Match the
// actual MCP tool name, not a command's title or the model's description.
function searchArgs(value: unknown) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.entries(value).every(([key, item]) => (key === "query" || key === "toolSummary") && typeof item === "string");
}

export async function decide(input: Turn, { toolCall, options }: Params) {
  function option(kind: string) {
    const id = options?.find(o => o.kind === kind)?.optionId;
    if (typeof id === "string" && id && options?.filter(o => o.optionId === id).length === 1) return id;
  }
  let optionId = option("reject_once");
  const allow = option("allow_once");
  if (allow && typeof toolCall?.title === "string" && toolCall.title.trim()) {
    const title = toolCall.title;
    const detail = JSON.stringify(toolCall.rawInput ?? toolCall.content ?? {}, null, 2);
    try {
      const discovery = input.tools && toolCall.name === "mcp_pi-roam_tool_search" && toolCall.kind === "other" &&
        title === `Run ${toolCall.name}` && searchArgs(toolCall.args) && searchArgs(toolCall.rawInput);
      if (discovery || (await input.permission({ title, detail })) === true) optionId = allow;
    } catch { /* An unavailable approval UI is a denial. */ }
  }
  return { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } };
}

// One child, one outstanding client request at a time. Server requests have their own ID space.
export async function turn(input: Turn): Promise<void> {
  const { cwd, signal } = input;
  signal.throwIfAborted();
  const child = spawn("agy", ["acp"], { cwd, stdio: ["pipe", "pipe", "ignore"], detached: true });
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
    if (frame.jsonrpc !== "2.0") throw new Error("Invalid agy ACP frame");
    if (!frame.method) {
      if (!pending || frame.id !== id) return;
      const { method, resolve } = pending;
      pending = undefined;
      // Do not persist upstream error bodies, login URLs or credentials in the transcript.
      if (frame.error) {
        const reason = method === "session/resume" ? "Could not resume. Start a new conversation." :
          `Request failed (${Number(frame.error.code)}). Check agy in a terminal.`;
        throw new Error(`agy ${method}: ${reason}`);
      }
      resolve(frame.result);
      return;
    }
    const params: Params = frame.params;
    const active = pending?.method === "session/prompt" && params?.sessionId === sessionId && !signal.aborted;
    if (frame.id == null) {
      if (active && frame.method === "session/update") observe(input, params.update);
    } else if (active && frame.method === "session/request_permission") {
      void decide(input, params).then(result => {
        if (pending && !signal.aborted) send({ id: frame.id, result });
      }).catch(fail);
    } else {
      send({ id: frame.id, error: { code: -32601, message: "Unsupported client request" } });
    }
  }

  let buffer = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    try {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop()!;
      if (buffer.length > 16 * 1024 * 1024) throw new Error("Oversized agy ACP frame");
      for (const line of lines) if (line.trim()) receive(line);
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
      if (!config?.find(c => c.id === configId)?.options.some(o => o.value === value)) {
        throw new Error(`Unsupported agy ${configId}: ${value}`);
      }
      config = (await request("session/set_config_option", { sessionId, configId, value })).configOptions;
      if (config?.find(c => c.id === configId)?.currentValue !== value) {
        throw new Error(`agy did not select ${configId}: ${value}`);
      }
    }
    await Promise.race([input.onSession(sessionId), failure]);
    const response = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: input.text }] });
    if (response.stopReason !== "end_turn") throw new Error(`agy stopped: ${response.stopReason}`);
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
