import { setTimeout as delay } from "node:timers/promises";
import { realpath } from "node:fs/promises";
import {
  arr, BACKGROUND_CONTEXT, contribute, defineFacet, int, map, obj, PersonId, SessionId,
  SessionRequestWrites, str, until, uuidv7, withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  type Api, CompactionTask, defineExtension, GenerationTask, hook, type HookApi, LiveDoc, type Model, RequestSettled, WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
  HarnessPlugins, type HeldThing, HeldThings, SessionHarness, SessionSettings, thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { turn } from "./acp.ts";
import { agyPlugin, AntigravityModels, Approval, Owner, Steps } from "./plugin.ts";
import { grantPeerReply, submitted } from "./input.ts";
import { provider, type Dispatch } from "./stream.ts";
import { roamPrompt } from "./prompt.ts";
import { bridgeGate, catalog, roamTools } from "./tools.ts";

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
  const tickets = new WeakMap<object, Dispatch>();
  thingHarness(self, AntigravityModels);
  self.contribute(ModelProviderCode, [{ kind: AntigravityModels.name, load: async () => provider(tickets) }]);
  contribute(host, agyPlugin.id("store"), self => {
    const settings = self.registry(SessionSettings);
    const harness = self.registry(SessionHarness);
    const held = self.registry(HeldThings);
    const saved = self.document(Saved);
    const replies = self.document(Replies);
    const requests = self.get(SessionRequestWrites, { session: self.registry(WorkerRuntime).value.session });
    const authority = self.get(Owner, {});
    const lifetime = new AbortController();
    self.open(async () => lifetime, controller => controller.abort());

    // The generation owns each live ACP request. A settlement wakes it without starting a second turn.
    async function ask(api: HookApi, owner: PersonId, cwd: string, detail: string, signal: AbortSignal) {
      const wait = withAbortSignal(signal, BACKGROUND_CONTEXT);
      // Keep the receipt even if Stop races with raise, so we can withdraw it.
      signal.throwIfAborted();
      const { request } = await requests.raise({
        type: Approval.name, input: { detail }, why: cwd, to: [owner],
        origin: { conversation: conversationKey(api.conversationId), toolCall: uuidv7() }, invocation: String(api.taskId),
      }, BACKGROUND_CONTEXT);
      try {
        const deadline = Date.now() + Approval.lasts;
        while (Date.now() < deadline) {
          const reply = await api.readSignal(RequestSettled, request, wait);
          if (!reply) { await delay(300, undefined, { signal }); continue; }
          if (reply.kind !== "value" || reply.value.status !== "resolved") return;
          const answer = reply.value.result;
          return !!answer && typeof answer === "object" && "choice" in answer && answer.choice === "Allow once" &&
            await authority.require({}, wait) === owner;
        }
      } finally {
        if (signal.aborted) await requests.withdraw({ request }, BACKGROUND_CONTEXT).catch(() => {});
      }
    }

    function dispatch(api: HookApi, model: Model<Api>): Dispatch {
      return async (output, { messages }, effort) => {
        const session = harness.value;
        const now = settings.value;
        if (!session || !now?.known || now.ended) throw new Error("Antigravity conversation unavailable.");
        const stop = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, output.signal, stop.signal]);
        const active = withAbortSignal(signal, BACKGROUND_CONTEXT);
        try {
          const key = conversationKey(api.conversationId);
          const row = now.conversations.get(key);
          const child = key === now.main ? undefined : row?.name;
          const agent = await api.agent(active);
          const run = (await api.snapshot(LiveDoc, api.conversationId, active))?.run;
          if (!run?.first || run.turns || !run.inputs.length || run.taskId !== api.taskId ||
              agent.model?.provider !== model.provider || agent.model.modelId !== model.id ||
              row?.archived || (key !== now.main && !child)) throw new Error("No matching live Antigravity turn.");
          if (row?.reply) throw new Error("Antigravity subagents need a plain text task. Spawn without a reply schema.");
          const page = await api.entries({ minEntryId: run.first, order: "ascending" }, 64, undefined, active);
          if (page.next) throw new Error("Too many inputs. Send a smaller batch.");
          const location = await session.location(key, active);
          const find = (id: string, tick: string) => [...held.value?.things.values() ?? []].flat()
            .find(t => t.thing === id && t.granted.has(tick) && t.ref.state.value.kind === "live" && t.ref.granted.has(tick));
          const machine = location && find(location.machine, "work");
          const account = find(model.provider, "use");
          if (!location || machine?.kind !== ThisDevice.name || account?.kind !== AntigravityModels.name) {
            throw new Error("Antigravity needs a provider and working folder on This device.");
          }
          const { cli } = account.ref as unknown as HeldThing<typeof AntigravityModels>["ref"];
          const valid = () => {
            const current = settings.value;
            const own = current?.known ? current.conversations.get(key) : undefined;
            const at = own && own.location !== undefined ? own.location : session.locations.value[now.main];
            return !!current?.known && !current.ended && current.main === now.main && !session.closing &&
              (!child || own?.name === child && !own.archived) &&
              at?.machine === location.machine && at.folder === location.folder && cli.value === "ready" &&
              find(model.provider, "use")?.ref === account.ref && find(location.machine, "work")?.ref === machine.ref;
          };
          if (!valid()) throw new Error("Antigravity access changed.");
          const revoke = () => stop.abort();
          void Promise.race([
            until(held, () => !valid(), active), until(settings, () => !valid(), active),
            until(session.locations, () => !valid(), active), until(cli, status => status !== "ready", active),
            ...[machine, account].map(t => until(t.ref.state, state => state.kind !== "live", active)),
          ]).then(revoke, revoke);

          const owner = await authority.require({}, active);
          const cwd = await realpath(location.folder);
          const prior = saved.value.sessions[key];
          const { text, last: entry, pending, reporters, fromOwner } = submitted(
            page.items, owner, now, key, location.machine, !!prior, replies.value.conversations[key],
          );
          if (prior && (prior.cwd !== cwd || prior.provider !== model.provider || prior.person !== owner)) {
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
          const list = catalog(agent);
          const steps = await turn({ ...output, signal, model: model.id, effort, text, cwd, sessionId: prior?.id,
            systemPrompt: roamPrompt(messages, list, child),
            tools: { list, invoke: roamTools(session.durable, api, onDelegated) },
            approve: async (detail, signal) => await ask(api, owner, cwd, detail, signal) && valid(),
            async onSession(id) {
              if (!valid()) throw new Error("Antigravity access changed.");
              // Commit before sending: on interruption don't replay a command or edit.
              if (reporters.size) await replies.change(draft => { draft.conversations[key] = pending; }, active);
              await saved.change(draft => {
                draft.sessions[key] = { id, cwd, person: owner, provider: model.provider, last: entry };
              }, active);
            },
          });
          if (steps.length) await session.durable.commit(tx => tx.appendEntry(api.conversationId, {
            kind: Steps.kind, data: steps,
          }), active);
        } finally {
          stop.abort();
          if (lifetime.signal.aborted && !output.signal.aborted && !session.closing) {
            // Durable classifies even an "aborted" response as model_error unless its task was marked.
            // The mark signals this invocation; cancel the join then, or we'd wait for ourselves.
            await session.durable.abortTask(api.taskId, withAbortSignal(output.signal, BACKGROUND_CONTEXT))
              .catch(error => { if (!output.signal.aborted && !session.closing) throw error; });
          }
        }
      };
    }

    const interactive = hook(GenerationTask, {
      beforeProviderRequest({ model, payload }, api) {
        if (model.api === "antigravity-acp" && payload && typeof payload === "object") tickets.set(payload, dispatch(api, model));
        return undefined;
      },
    });
    self.contribute(HarnessPlugins, [defineExtension({
      name: agyPlugin.id("interactive"), hooks: [bridgeGate, nativeHistory, interactive],
    })]);
  });
});
