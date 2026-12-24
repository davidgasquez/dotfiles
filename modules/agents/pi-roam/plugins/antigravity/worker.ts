import { realpath } from "node:fs/promises";
import {
  arr, contribute, defineFacet, int, map, obj, PersonId, SessionId, str, withAbortSignal, BACKGROUND_CONTEXT,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  CompactionTask, defineExtension, GenerationTask, hook, LiveDoc, type Message,
} from "@earendil-works/pi-roam/v1/worker";
import {
  HarnessPlugins, HeldThings, SessionHarness, SessionSettings, thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { turn } from "./acp.ts";
import { agyPlugin, AntigravityModels, Owner } from "./plugin.ts";
import { grantPeerReply, submitted } from "./input.ts";
import { provider, type Dispatch } from "./stream.ts";
import { roamPrompt } from "./prompt.ts";
import { bridgeGate, roamTools, toolOverview } from "./tools.ts";

const Saved = agyPlugin.document("sessions", {
  version: 1, persist: true, checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
  schema: obj({ sessions: map(obj({ id: str(), cwd: str(), provider: str(), person: PersonId, last: int() })) }),
  initial: () => ({ sessions: {} }),
});

// Persisted per-conversation reply allowances granted by outgoing agent-to-agent sends.
const Replies = agyPlugin.document("replies", {
  version: 1, persist: true, checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
  schema: obj({ conversations: map(arr(SessionId)) }),
  initial: () => ({ conversations: {} }),
});

// ACP owns its history. A Durable summary has no interactive ticket and would block the next send.
const nativeHistory = hook(CompactionTask, {
  async beforeCompact(_, api, ctx) {
    const { model } = await api.agent(ctx);
    if (model && api.models.getModel(model.provider, model.modelId)?.api === "antigravity-acp") {
      return { kind: "decline" };
    }
  },
});

export default defineFacet((host, self) => {
  const tickets = new WeakMap<Message, Dispatch>();
  thingHarness(self, AntigravityModels);
  self.contribute(ModelProviderCode, [{ kind: AntigravityModels.name, load: async () => provider(tickets) }]);
  contribute(host, agyPlugin.id("store"), self => {
    const settings = self.registry(SessionSettings);
    const harness = self.registry(SessionHarness);
    const held = self.registry(HeldThings);
    const saved = self.document(Saved);
    const replies = self.document(Replies);
    const authority = self.get(Owner, {});
    const lifetime = new AbortController();
    self.open(async () => lifetime, controller => controller.abort());
    self.contribute(HarnessPlugins, [defineExtension({
      name: agyPlugin.id("interactive"), hooks: [bridgeGate, nativeHistory, hook(GenerationTask, {
        async beforeRequest({ messages }, api, ctx) {
          const now = settings.value;
          if (!now?.known || now.ended) return;
          const key = conversationKey(api.conversationId);
          const row = now.conversations.get(key);
          const child = key === now.main ? undefined : row?.name;
          if (row?.archived || (key !== now.main && !child)) return;
          const agent = await api.agent(ctx);
          const choice = agent.model;
          if (!choice || api.models.getModel(choice.provider, choice.modelId)?.api !== "antigravity-acp") return;
          const run = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run;
          const last = messages.at(-1);
          if (!run?.first || run.turns || run.taskId !== api.taskId || !last) return;
          const page = await api.entries({ minEntryId: run.first, order: "ascending" }, 64, undefined, ctx);
          const session = harness.value;
          if (!session) return;
          const location = await session.location(key, ctx);
          const overview = toolOverview(agent);
          const marker = { ...last };
          tickets.set(marker, async (output, model, effort) => {
            const signal = AbortSignal.any([lifetime.signal, output.signal]);
            try {
              signal.throwIfAborted();
              const canWork = () => location && [...held.value?.things.values() ?? []].some(group => group.some(item =>
                item.thing === location.machine && item.kind === ThisDevice.name && item.granted.has("work") &&
                item.ref.state.value.kind === "live" && item.ref.granted.has("work")));
              if (!location || !canWork()) {
                throw new Error("Antigravity needs a working folder on This device.");
              }
              if (page.next || model !== choice.modelId) throw new Error("Conversation changed. Please send again.");
              if (row?.reply) throw new Error("Antigravity subagents need a plain text task. Spawn without a reply schema.");
              const owner = await authority.require({}, withAbortSignal(signal, BACKGROUND_CONTEXT));
              const cwd = await realpath(location.folder);
              const prior = saved.value.sessions[key];
              const { text, last: entry, pending, reporters, fromOwner } = submitted(
                page.items, owner, now, key, location.machine, !!prior, replies.value.conversations[key],
              );
              if (prior && (prior.cwd !== cwd || prior.provider !== choice.provider || prior.person !== owner)) {
                throw new Error("Antigravity's working folder or account changed. Start a new conversation.");
              }
              if (prior && prior.last >= entry) throw new Error("Already sent to Antigravity. Send a new message to continue.");
              const onDelegated = child ? undefined : async (target: SessionId) => {
                // Open inboxes classify even acknowledgements as new messages.
                if (!fromOwner && reporters.has(target)) return;
                await replies.change(draft => {
                  draft.conversations[key] = grantPeerReply(draft.conversations[key] ?? [], target);
                }, BACKGROUND_CONTEXT);
              };
              const invoke = roamTools(session.durable, api, output.onActivity, onDelegated);
              await turn({ ...output, signal, model, effort, text, cwd, sessionId: prior?.id,
                systemPrompt: roamPrompt(messages, overview, child),
                async tools(...args) {
                  const current = settings.value;
                  if (!current?.known || current.ended || current.main !== now.main || !canWork() ||
                      (child && (!current.conversations.get(key)?.name || current.conversations.get(key)?.archived))) {
                    throw new Error("Antigravity conversation unavailable");
                  }
                  return invoke(...args);
                },
                async onSession(id) {
                  // Commit before sending: on interruption don't replay a command or edit.
                  if (reporters.size) {
                    await replies.change(draft => {
                      if (pending.length) draft.conversations[key] = pending;
                      else delete draft.conversations[key];
                    }, withAbortSignal(signal, BACKGROUND_CONTEXT));
                  }
                  await saved.change(draft => {
                    draft.sessions[key] = { id, cwd, person: owner, provider: choice.provider, last: entry };
                  }, withAbortSignal(signal, BACKGROUND_CONTEXT));
                },
              });
            } finally {
              if (lifetime.signal.aborted && !output.signal.aborted && !session.closing) {
                // Durable classifies even an "aborted" response as model_error unless its task was marked.
                // The mark signals this invocation; cancel the join then, or we'd wait for ourselves.
                await session.durable.abortTask(api.taskId, withAbortSignal(output.signal, BACKGROUND_CONTEXT))
                  .catch(error => { if (!output.signal.aborted && !session.closing) throw error; });
              }
            }
          });
          return { messages: [...messages.slice(0, -1), marker] };
        },
      })],
    })]);
  });
});
