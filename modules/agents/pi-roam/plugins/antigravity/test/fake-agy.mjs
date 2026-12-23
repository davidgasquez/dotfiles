import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";

const frames = new URL("./frames", import.meta.url);
if (process.argv[2] === "models") {
  console.log("new-high\tTest model (High)");
  process.exit(0);
}
if (process.argv.slice(2).join(" ") !== "acp") process.exit(1);
const send = frame => console.log(JSON.stringify({ jsonrpc: "2.0", ...frame }));
const sessionId = "native";
const update = (sessionUpdate, data, session = sessionId) => send({
  method: "session/update", params: { sessionId: session, update: { sessionUpdate, ...data } },
});
const content = text => ({ content: { type: "text", text } });
let model = "old";
const config = () => ({ configOptions: [
  { id: "model", currentValue: model, options: [{ value: "new" }] },
  { id: "thought_level", currentValue: "high", options: [{ value: model === "old" ? "low" : "high" }] },
] });
let prompt, mcp;
async function invoke(name, args) {
  const response = await fetch(mcp.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: mcp.headers[0].value },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return response.json();
}
const workspaces = "pi__things__workspace__workspaces";
async function probe() {
  const catalog = await invoke("tool_search", { query: workspaces });
  const listed = JSON.stringify(catalog.result).includes(workspaces);
  const call = (name, args = {}) => invoke("tool_call", { name, arguments: args });
  const rows = await call(workspaces);
  const invalid = await call(workspaces, { under: false });
  const forbidden = await call("handoff");
  const report = {
    listed, names: rows.result.isError ? null : JSON.parse(rows.result.content[0].text).map(row => row.name),
    invalid: invalid.result.isError, forbidden: forbidden.result.isError,
  };
  appendFileSync(new URL("./probes", import.meta.url), `${JSON.stringify(report)}\n`);
}
for await (const line of createInterface({ input: process.stdin })) {
  appendFileSync(frames, `${line}\n`);
  const { method, params, id } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === "session/new" || method === "session/resume") {
    [mcp] = params.mcpServers;
    if (mcp && !(await invoke("tool_search", {})).error) throw Error("Search before checkpoint was allowed");
  }
  switch (method) {
    case "initialize":
      reply({ protocolVersion: 1, agentCapabilities: existsSync("legacy-cli") ? {} : {
        _meta: { antigravity: { systemPrompt: { append: true } } },
      } });
      break;
    case "session/resume":
      if (params.sessionId === "lost") send({ id, error: { code: -32000, message: "Session not found" } });
      else {
        update("agent_message_chunk", content("old reply"));
        reply({ sessionId, ...config() });
      }
      break;
    case "session/new": reply({ sessionId, ...config() }); break;
    case "session/set_config_option":
      if (params.configId === "model") model = params.value;
      reply(config());
      break;
    case "session/prompt": {
      if (!existsSync(new URL("./saved", import.meta.url))) process.exit(2);
      prompt = id;
      if (mcp) await probe();
      update("agent_message_chunk", content("elsewhere"), "unrelated");
      update("agent_thought_chunk", content("thinking"));
      update("tool_call", { title: "Run command" });
      send({ id: "fs", method: "fs/read_text_file", params: { sessionId, path: "/etc/passwd" } });
      const kinds = ["allow_always", "reject_always"];
      if (!existsSync("persistent-only")) kinds.push("allow_once", "reject_once");
      const options = kinds.map(kind => ({ kind, optionId: `:${kind}` }));
      const toolCall = { title: "Execute?", rawInput: { command: "echo hello" } };
      send({ id, method: "session/request_permission", params: { sessionId, toolCall, options } });
      break;
    }
    case "session/cancel": process.exit(0); break;
    case undefined:
      if (id === prompt) {
        update("agent_message_chunk", content("Hello!"));
        reply({ stopReason: "end_turn" });
      }
      break;
    default: process.exit(3);
  }
}
