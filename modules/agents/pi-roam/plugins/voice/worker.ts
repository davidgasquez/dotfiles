import { createHash } from "node:crypto";
import { agentKind, checkValue, type Context, defineFacet } from "@earendil-works/pi-roam/v1";
import { inputAuthor, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { GenerationTask, hook, type HookApi } from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import { ASTRA, Clip, Recording } from "./plugin.ts";

function logAudio(task: "expand_clip" | "attach_audio", start: number, outcome: "success" | "error" | "cancelled") {
  process.stderr.write(`david.voice: task=${task} outcome=${outcome} ms=${Math.round(performance.now() - start)}\n`);
}

// Roam expansions are text/images only. Keep a small reference in history;
// only the Responses hook replaces it with audio. Never interpret a path,
// remote URL, or any of the user's prose as a source of audio.
export function digest(clip: Clip) {
  return createHash("sha256").update(clip.mime).update(clip.data).digest("hex");
}

function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}

const marker = new RegExp(`^<mention n="\\d+" type="${agentKind(Recording.name)}" clip="([a-f0-9]{64})" `);
function textOf(part: unknown) {
  return record(part) && part.type === "input_text" && typeof part.text === "string" ? part.text : "";
}

// As in inputDraft: skip the sender, possible chat digest, and typed text.
// A pasted copy of a mention tag isn't an attachment.
function references(input: unknown[]) {
  const found: { index: number; at: number; id: string }[] = [];
  for (const [index, item] of input.entries()) {
    if (!record(item) || item.role !== "user" || !Array.isArray(item.content)) continue;
    const parts = item.content;
    if (!textOf(parts[0]).startsWith('<sender kind="person"')) continue;
    const start = textOf(parts[1]).startsWith("<chat>") ? 3 : 2;
    for (let at = start; at < parts.length; at++) {
      const id = marker.exec(textOf(parts[at]))?.[1];
      if (id) found.push({ index, at, id });
    }
  }
  return found;
}

export function accepts(model: { id: string; api: string; baseUrl: string }, providerType: string | undefined) {
  return providerType === "openai-codex" && model.id === ASTRA && model.api === "openai-codex-responses" &&
    /^https:\/\/chatgpt\.com\/backend-api(\/codex)?\/?$/.test(model.baseUrl);
}

type History = Pick<HookApi, "entries" | "conversationId">;

// Reuse the last request's clips across tool rounds. Rehydrate directly
// from this conversation's committed mentions after a worker reload.
export function audioRequests() {
  let previous: History["conversationId"] | undefined;
  let cache = new Map<string, Clip>();
  return async (payload: unknown, api: History, ctx: Context) => {
    if (!record(payload) || payload.model !== ASTRA || !Array.isArray(payload.input)) return;
    const refs = references(payload.input);
    if (!refs.length) return;
    // Provider requests replay old clips on every tool round. Only report failures here.
    const start = performance.now();
    try {
      const wanted = new Set(refs.map(ref => ref.id));
      const clips = new Map<string, Clip>();
      if (previous === api.conversationId) {
        for (const [id, clip] of cache) if (wanted.has(id)) clips.set(id, clip);
      }
      let cursor;
      while (clips.size < wanted.size) {
        const page = await api.entries({ order: "descending" }, 16, cursor, ctx);
        for (const entry of page.items) {
          if (inputAuthor(entry)?.kind !== "person") continue;
          for (const mention of inputMentions(entry)) {
            if (mention.type !== Recording.name || mention.outcome !== "expanded" || checkValue(Clip, mention.subject)) continue;
            const clip = mention.subject as Clip;
            const id = digest(clip);
            if (wanted.has(id)) clips.set(id, clip);
          }
        }
        cursor = page.next;
        if (!cursor) break;
      }
      previous = api.conversationId;
      cache = clips;
      const input = [...payload.input];
      for (const { index, at, id } of refs) {
        const clip = clips.get(id);
        if (!clip) continue;
        const audio = { type: "input_audio", audio_url: `data:${clip.mime};base64,${clip.data}` };
        const item = input[index];
        input[index] = { ...item, content: item.content.with(at, audio) };
      }
      return { payload: { ...payload, input } };
    } catch (error) {
      logAudio("attach_audio", start, ctx.abortSignal?.aborted ? "cancelled" : "error");
      throw error;
    }
  };
}

export default defineFacet((_host, self) => {
  mentionExpander(self, Recording, {
    ids: () => [],
    available: () => ({ kind: "readable" }),
    expand: async clip => {
      const start = performance.now();
      let success = false;
      try {
        const id = digest(clip);
        success = true;
        return {
          kind: "expanded", content: [],
          attributes: [["clip", id], ["note", "Audio requires GPT-6.3 Astra on OpenAI Codex."]],
        };
      } finally {
        logAudio("expand_clip", start, success ? "success" : "error");
      }
    },
  });
  const attach = audioRequests();
  // Never rely on the picker for routing: older clips replay on model switches.
  thingHarness(self, ModelProvider, accounts => ({
    hooks: [hook(GenerationTask, {
      beforeProviderRequest({ model, payload }, api, ctx) {
        const account = accounts.find(row => row.thing === model.provider && row.granted.has("use"));
        if (accepts(model, account?.ref.info.value.providerType)) return attach(payload, api, ctx);
      },
    })],
  }));
});
