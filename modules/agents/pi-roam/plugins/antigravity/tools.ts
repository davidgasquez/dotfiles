import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
  type Agent, CODEMODE_TOOL_NAME, type Harness, hook, type HookApi, type JsonObject, namespacesOf,
  NestedCallDoc, type NestedCallState, ToolTask,
} from "@earendil-works/pi-roam/v1/worker";
import type { listenMcp, McpResult } from "./mcp.ts";

// Durable bounds plain tool text, but not a plugin's structured JSON output.
function bounded(value: string) {
  return value.length > 128_000 ? `${value.slice(0, 128_000)}\n[Truncated; request a smaller result.]` : value;
}

function text(value: string, isError = false): McpResult {
  return { content: [{ type: "text", text: bounded(value) }], isError };
}

// A script may reach enabled, nested-callable tools, but only if this conversation
// actually gets Code Mode. With it off, offer just the direct, callable intersection.
function available(agent: Agent) {
  const direct = new Set(agent.tools.map(t => t.name));
  return agent.callable.filter(t => !t.name.startsWith("pi.codemode.") &&
    (direct.has(CODEMODE_TOOL_NAME) || direct.has(t.name)));
}

// A gate can park and wake after access changed. Recheck Code Mode in
// the tool's phase as well as when serving discovery and accepting calls.
export const bridgeGate = hook(ToolTask, {
  async beforeTool({ parent, name }, api, ctx) {
    if (!parent || parent.callId !== `antigravity-${parent.taskId}`) return;
    if (!available(await api.agent(ctx)).some(t => t.name === name)) {
      return { block: "No longer available in this conversation" };
    }
  },
});

// Use the same permission-filtered index for the prompt and live discovery.
export function toolOverview(agent: Agent) {
  const spaces = namespacesOf(agent.extensions);
  const namespaces = new Map<string, string>();
  const other = [];
  for (const tool of available(agent)) {
    const space = spaces.get(tool.name);
    if (space) namespaces.set(space.name, space.description);
    else other.push(tool.name);
  }
  return { namespaces: Object.fromEntries(namespaces), other };
}

function search(agent: Agent, query: string): McpResult {
  if (query.length > 1024) return text("Use a shorter tool search query.", true);
  const normalized = query.toLowerCase().trim();
  if (!normalized) return text(JSON.stringify(toolOverview(agent)));
  const tools = available(agent);
  const spaces = namespacesOf(agent.extensions);
  const terms = normalized.split(/\s+/);
  const matches = tools.flatMap(tool => {
    const name = tool.name.toLowerCase();
    const description = tool.description.toLowerCase();
    const space = spaces.get(tool.name)?.name.toLowerCase();
    if (!terms.every(term => name.includes(term) || description.includes(term) || space === term)) return [];
    const rank = name === normalized ? 3 : space === terms[0] ? 2 :
      terms.every(term => name.includes(term)) ? 1 : 0;
    return [{ tool, rank }];
  }).sort((a, b) => b.rank - a.rank);
  if (!matches.length) return text("No matching tools. Search with fewer keywords or omit query for namespaces.");
  const results = [];
  let budget = 16_000;
  for (const { tool: { name, description, parameters }, rank } of matches) {
    const item = { name, description, inputSchema: parameters };
    const size = JSON.stringify(item).length;
    if (size > budget && results.length) break;
    results.push(item);
    budget -= size;
    if (rank === 3) return text(JSON.stringify({ tools: results, instructions: spaces.get(name)?.instructions }));
  }
  const more = matches.slice(results.length);
  // A namespace (optionally followed by keywords) ranks ahead of substring hits.
  const instructions = matches[0].rank === 2 ? spaces.get(matches[0].tool.name)?.instructions : undefined;
  return text(JSON.stringify({ tools: results, instructions, ...(more.length ? {
    otherMatches: more.slice(0, 60).map(m => m.tool.name),
    hint: "Search by exact name for its schema, or narrow the query.",
  } : {}) }));
}

// Only the value visible to a nested caller and its diagnostics, never UI details,
// task metadata or an entire stored tool receipt. Preserve native image results.
type Returned = Pick<NonNullable<NestedCallState["result"]>, "structuredOutput" | "structured" | "diagnostics" | "isError">;
export function render(result: Returned, name?: string): McpResult {
  const content: McpResult["content"] = [];
  const value = result.structuredOutput;
  // Durable can successfully deliver a failed task. Only interpret the subagent contracts,
  // not arbitrary tool JSON or an error field inside a successful schema result.
  let isError = result.isError;
  if (result.structured && value && typeof value === "object" && !Array.isArray(value)) {
    if (name === "pi__subagents__tools__spawn" || name === "pi__subagents__tools__send") {
      isError ||= typeof value.error === "string";
    } else if (name === "pi__subagents__tools__answer") {
      isError ||= value.state === "failed" || value.state === "stopped";
    }
  }
  if (value !== undefined) {
    if (result.structured || typeof value === "string") {
      content.push({ type: "text", text: bounded(typeof value === "string" ? value : JSON.stringify(value)) });
    } else {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        if (item.type === "text" && typeof item.text === "string") content.push({ type: "text", text: item.text });
        if (item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string") {
          content.push({ type: "image", mimeType: item.mimeType, data: item.data });
        }
      }
    }
  }
  for (const diagnostic of result.diagnostics) {
    content.push({ type: "text", text: `${diagnostic.severity}: ${diagnostic.message}` });
  }
  if (!content.length) return text(result.isError ? "Tool failed" : "Done", result.isError);
  return { content, isError };
}

// Only an outgoing agent-to-agent message ("message", never "reply") grants the target
// session one reply back in this conversation.
export function delegatedSession(
  name: string,
  input: JsonObject,
  result: Pick<Returned, "isError" | "structured" | "structuredOutput">,
): SessionId | undefined {
  if (name !== "pi__agent_to_agent__messages__send" || result.isError || !result.structured) return undefined;
  const value = result.structuredOutput;
  if (!value || typeof value !== "object" || Array.isArray(value) || value.as !== "message") return undefined;
  return typeof input.session === "string" && input.session ? input.session as SessionId : undefined;
}

// A generation has no executeTool() convenience method. Use Durable's public
// nested task and result document directly, owned by this generation. The tool
// resolves again and runs validation, gates and hooks in the real conversation.
// No synthetic assistant entry or second model request; ACP owns presentation.
export function roamTools(
  durable: Harness,
  api: HookApi,
  activity: (name: string) => void,
  onDelegated?: (session: SessionId) => Promise<void>,
): Parameters<typeof listenMcp>[1] {
  return async (method, args, signal) => {
    const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT);
    const conversation = await durable.conversation(api.conversationId, ctx);
    const agent = await conversation?.agent(ctx);
    if (!agent) return text("Conversation unavailable", true);
    if (method === "tool_search") return search(agent, String(args.query ?? ""));
    const { name, arguments: input } = args;
    if (typeof name !== "string" || !available(agent).some(t => t.name === name)) {
      return text("Unavailable in this conversation. Use tool_search for current names.", true);
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) return text("Expected an arguments object", true);
    signal.throwIfAborted();
    activity(name);
    const parent = api.taskId;
    const parentCallId = `antigravity-${parent}`;
    const key = randomUUID();
    // Never lose the child ID to a cancellation racing the commit.
    const child = await durable.commit(async tx => {
      const owner = await tx.task(parent);
      if (owner?.state.status !== "running" || owner.abortRequested || owner.conversationId !== api.conversationId) {
        throw new Error("Antigravity turn ended");
      }
      signal.throwIfAborted();
      const index = await tx.doc(NestedCallDoc, parent, key, null);
      const id = await tx.createTask(ToolTask, {
        kind: "nested", parent, parentCallId, key, progress: false,
        call: { type: "toolCall", id: `${parentCallId}/${key}`, name, arguments: input as JsonObject },
      }, { ownership: { kind: "task", taskId: parent }, abandonOnRestart: true });
      index.kind = "nested";
      index.taskId = id;
      return id;
    }, BACKGROUND_CONTEXT);
    const record = async () => {
      const result = (await durable.snapshot(NestedCallDoc, parent, key, BACKGROUND_CONTEXT))?.result;
      if (result && onDelegated) {
        const target = delegatedSession(name, input as JsonObject, result);
        if (target) await onDelegated(target);
      }
      return result;
    };
    try {
      await durable.waitForTask(child, ctx);
    } catch (error) {
      // Cancelling a wait alone does not stop a running or parked tool.
      await durable.abortTask(child, BACKGROUND_CONTEXT);
      await durable.waitForTask(child, BACKGROUND_CONTEXT);
      // A send may already have succeeded before the cancellation reached the task.
      if (onDelegated) await record();
      throw error;
    }
    const result = await record();
    return result ? render(result, name) : text("Tool interrupted or unavailable", true);
  };
}
