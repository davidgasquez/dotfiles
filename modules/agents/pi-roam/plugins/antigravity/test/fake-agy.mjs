import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const frames = new URL("./frames", import.meta.url);
if (process.argv[2] === "models") {
  console.log("gemini-4-neon-high\tTest model (High)");
  process.exit(0);
}
if (process.argv.slice(2).join(" ") !== "acp --sandbox") process.exit(1);
const send = frame => console.log(JSON.stringify({ jsonrpc: "2.0", ...frame }));
const delegation = existsSync(new URL("./delegation", import.meta.url));
const a2a = existsSync(new URL("./a2a", import.meta.url));
let sessionId = delegation || a2a ? crypto.randomUUID() : "native";
const update = (sessionUpdate, data, session = sessionId) => send({
  method: "session/update", params: { sessionId: session, update: { sessionUpdate, ...data } },
});
const content = text => ({ content: { type: "text", text } });
let model = "old", effort = "low", mode = "default";
const config = () => ({ configOptions: [
  { id: "mode", currentValue: mode, options: existsSync("auto") ? [{ value: "auto" }] : [{ value: "default" }] },
  { id: "model", currentValue: model, options: [{ value: "old" }, { value: "gemini-4-neon" }] },
  { id: "thought_level", currentValue: effort, options: (model === "old" ? ["low"] : ["medium", "high"]).map(value => ({ value })) },
] });
const concurrent = existsSync(new URL("./concurrent", import.meta.url));
// Exceed Durable's 20k-token keepRecentTokens and context threshold on the next send.
const highContext = existsSync(new URL("./high-context", import.meta.url));
const permissions = new Set();
let prompt, mcp, rpc = 0;
async function invoke(name, args = {}) {
  const response = await fetch(mcp.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: mcp.headers[0].value },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: name ? "tools/call" : "tools/list", params: { name, arguments: args } }),
  });
  return response.json();
}
const workspaces = "pi__things__workspace__workspaces";
async function probe() {
  const tools = mcp ? (await invoke()).result.tools : [];
  const listed = tools.some(t => t.name === workspaces);
  const rows = mcp && (await invoke(workspaces)).result;
  const report = {
    listed, names: rows ? JSON.parse(rows.content[0].text).map(row => row.name) : null,
    invalid: !mcp || !!(await invoke(workspaces, { under: false })).result?.isError || !listed,
    forbidden: !tools.some(t => /^(handoff|read|edit|write|bash|codemode|pi__terminals__.*)$/.test(t.name)),
  };
  appendFileSync(new URL("./probes", import.meta.url), `${JSON.stringify(report)}\n`);
}
// Real Roam subagent tools over the injected MCP endpoint. Each child runs its own fake CLI.
async function delegate() {
  const call = async (action, args) => {
    const { result } = await invoke(`pi__subagents__tools__${action}`, args);
    return { failed: result.isError, value: JSON.parse(result.content[0].text) };
  };
  const [a, b] = await Promise.all(["alpha", "beta"].map(name => call("spawn", { name, task: name, wait: true })));
  const follow = await call("send", { to: "alpha", message: "follow up", wait: true });
  const failure = await call("spawn", { name: "broken", task: "fail", wait: true });
  const status = await call("answer", { name: "broken" });
  appendFileSync(new URL("./reports", import.meta.url), JSON.stringify({ a, b, follow, failure, status }));
  await call("spawn", { name: "async", task: "fail" });
}
// Real Roam agent-to-agent sends over the injected MCP endpoint.
async function delegatePeers() {
  const { targets, blocked } = JSON.parse(readFileSync(new URL("./a2a", import.meta.url), "utf8"));
  const send = async (session, message) => {
    const { result } = await invoke("pi__agent_to_agent__messages__send", { session, message });
    return { failed: result.isError, text: result.content[0].text };
  };
  const sent = await Promise.all(targets.map((session, i) => send(session, `work ${i + 1}`)));
  const refused = blocked ? await send(blocked, "should fail") : null;
  appendFileSync(new URL("./a2a-sent", import.meta.url), `${JSON.stringify({ sent, refused })}\n`);
}
for await (const line of createInterface({ input: process.stdin })) {
  appendFileSync(frames, `${line}\n`);
  const { method, params, id } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === "session/new" || method === "session/resume") {
    [mcp] = params.mcpServers;
    if (mcp && !(await invoke(workspaces)).error) throw Error("Invocation before checkpoint was allowed");
  }
  switch (method) {
    case "initialize":
      reply({ protocolVersion: 1, agentCapabilities: existsSync("legacy-cli") ? {} : {
        sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true },
        _meta: { antigravity: { systemPrompt: { append: true } } },
      } });
      break;
    case "session/resume":
      if (delegation || a2a) sessionId = params.sessionId;
      if (params.sessionId === "lost") send({ id, error: { code: -32002, message: "Session not found" } });
      else {
        model = "gemini-4-neon";
        effort = "high";
        update("agent_message_chunk", content("old reply"));
        reply({ sessionId, ...config() });
      }
      break;
    case "session/new": reply({ sessionId, ...config() }); break;
    case "session/set_config_option":
      if (params.configId === "model") {
        model = params.value;
        effort = "medium";
      } else if (params.configId === "mode") mode = params.value;
      else if (params.configId === "thought_level") effort = params.value;
      reply(config());
      break;
    case "session/prompt": {
      if (!existsSync(new URL("./saved", import.meta.url))) process.exit(2);
      prompt = id;
      if (existsSync("diagnostics")) {
        const { notifications, error, stopReason } = JSON.parse(readFileSync("diagnostics", "utf8"));
        for (const notification of notifications ?? []) send(notification);
        if (error) send({ id, error });
        else reply({ stopReason: stopReason ?? "end_turn" });
        break;
      }
      if (a2a) {
        const text = params.prompt[0].text;
        if (text === "delegate to peers") await delegatePeers();
        else if (text.includes("trigger-ack:")) {
          const target = text.split("trigger-ack:")[1].trim();
          const { result } = await invoke("pi__agent_to_agent__messages__send", { session: target, message: "thanks" });
          appendFileSync(new URL("./a2a-ack", import.meta.url), `${JSON.stringify({ failed: result.isError, text: result.content[0].text })}\n`);
        }
        update("agent_message_chunk", content(`A2A handled ${sessionId}`));
        reply({ stopReason: "end_turn" });
        break;
      }
      if (delegation) {
        const text = params.prompt[0].text;
        if (text.startsWith("inspect @")) await delegate();
        if (text.endsWith("\nfail")) {
          send({ id, error: { code: -31001, message: "private error details" } });
          break;
        }
        update("agent_message_chunk", content(`Answer from ${sessionId}`));
        reply({ stopReason: "end_turn" });
        break;
      } else if (highContext) await probe();
      update("agent_message_chunk", content("elsewhere"), "unrelated");
      update("agent_thought_chunk", content(highContext ? "thinking ".repeat(12000) : "thinking"));
      update("tool_call", { toolCallId: "command", title: "Run command" });
      send({ id: "fs", method: "fs/read_text_file", params: { sessionId, path: "/etc/passwd" } });
      const kinds = ["allow_always", "reject_always"];
      if (!existsSync("persistent-only")) kinds.push("allow_once", "reject_once");
      const options = kinds.map(kind => ({ kind, optionId: `:${kind}`,
        _meta: { "agy.security.warning": { message: "Review command" } } }));
      const toolCall = { toolCallId: "command", title: "Execute?", rawInput: { command: "echo hello" } };
      permissions.add(id);
      send({ id, method: "session/request_permission", params: { sessionId, toolCall, options } });
      if (concurrent) {
        permissions.add("second");
        send({ id: "second", method: "session/request_permission", params: {
          sessionId, toolCall: { toolCallId: "other", title: "Second?", rawInput: { command: "echo second" } }, options,
        } });
      }
      break;
    }
    case "session/cancel": process.exit(0); break;
    case undefined:
      if (permissions.delete(id) && !permissions.size) {
        if (highContext) update("tool_call_update", { toolCallId: "command", kind: "edit", title: "File sample", status: "completed",
          content: [{ type: "diff", oldText: "before", newText: "after" }] });
        update("agent_message_chunk", content("Hello!"));
        // Two internal model calls, followed by a duplicate final snapshot (agy 1.6.2).
        const usage = { inputTokens: 4324, outputTokens: 96, cachedReadTokens: 19313, cachedWriteTokens: 0,
          thoughtTokens: 58, totalTokens: 23733 };
        const snapshot = (used, turnUsage) => update("usage_update", { used, size: 1048576, _meta: { antigravity: { turnUsage } } });
        snapshot(11843, { inputTokens: 2164, outputTokens: 80, cachedReadTokens: 9599, thoughtTokens: 44, totalTokens: 11843 });
        snapshot(highContext ? 1048576 : 11890, usage);
        send({ id: prompt, result: { stopReason: "end_turn", usage } });
      }
      break;
    default: process.exit(3);
  }
}
