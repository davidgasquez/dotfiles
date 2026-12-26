import type { Context } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { clampThinkingLevel, type Api, type AssistantMessage, type Model, type Models } from "@earendil-works/pi-roam/v1/worker";

export type BackgroundModel = {
  models: Pick<Models, "completeSimple">;
  model: Model<Api>;
  thinking: ModelChoice["thinking"];
  record?: (reply: AssistantMessage) => Promise<void>;
};

// A single tool-free request. Thinking and visible output share the response budget.
export async function complete({ models, model, thinking, record }: BackgroundModel, systemPrompt: string,
    input: unknown, tokens: number, signal: AbortSignal, telemetry?: Context["telemetry"]) {
  if (signal.aborted) return "";
  if (model.api === "antigravity-acp") throw new Error("This model requires a live chat turn");
  const level = clampThinkingLevel(model, thinking);
  const reasoning = level === "off" ? undefined : level;
  const ceiling = !reasoning ? tokens : reasoning === "minimal" || reasoning === "low" ? 4096 :
    reasoning === "medium" ? 10240 : 18432;
  const reply = await models.completeSimple(model, {
    systemPrompt, messages: [{ role: "user", content: JSON.stringify(input), timestamp: Date.now() }],
  }, { reasoning, maxTokens: Math.min(model.maxTokens, ceiling), maxRetries: 0, cacheRetention: "none", signal, telemetry });
  // A late, partial or unusable reply can still be billable.
  await record?.(reply);
  if (signal.aborted) return "";
  if (reply.stopReason === "error") throw new Error("Background provider failed");
  if (reply.stopReason !== "stop") return "";
  return reply.content.flatMap(p => p.type === "text" ? [p.text] : []).join("");
}
