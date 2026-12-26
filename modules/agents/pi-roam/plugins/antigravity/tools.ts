import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
  type Agent, CODEMODE_TOOL_NAME, type Harness, hook, type HookApi, type JsonObject, namespacesOf,
  NestedCallDoc, type NestedCallState, ToolTask,
} from "@earendil-works/pi-roam/v1/worker";
import type { Invoke, McpResult, McpTool } from "./mcp.ts";

// Durable bounds plain tool text, but not a plugin's structured JSON output.
function bounded(value: string) {
  return value.length > 128_000 ? `${value.slice(0, 128_000)}\n[Truncated; request a smaller result.]` : value;
}

function text(value: string, isError = false): McpResult {
  return { content: [{ type: "text", text: bounded(value) }], isError };
}

// Do not offer a second, unsandboxed path to native coding operations.
const local = new Set(["bash", "read", "write", "edit"]);
function available(agent: Agent) {
  const direct = new Set(agent.tools.map(t => t.name));
  return agent.callable.filter(t => !local.has(t.name) && !t.name.startsWith("pi__terminals__") &&
    !t.name.startsWith("pi.codemode.") &&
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

// Let agy discover tools lazily. Include the namespace guidance a script would get from api().
export function catalog(agent: Agent): McpTool[] {
  const spaces = namespacesOf(agent.extensions);
  return available(agent).map(({ name, description, parameters }) => ({
    name, description: [description, spaces.get(name)?.instructions].filter(Boolean).join("\n"),
    inputSchema: parameters,
  }));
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
  onDelegated?: (session: SessionId) => Promise<void>,
): Invoke {
  return async (name, input, signal) => {
    const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT);
    signal.throwIfAborted();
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
