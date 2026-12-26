import {
  allow,
  constant,
  type Context,
  defineFacet,
  deny,
  invalid,
  until,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { InboxDoc, LiveDoc, type SubmissionId } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { delegates, type Result, Tasks } from "./plugin.ts";

const main = conversationId(ROOT_MAIN);
const prefix = `${delegates.name}:`;

export default defineFacet(host => {
  host.serve(
    Tasks,
    (_params, _principal, _admitted, self) => {
      const harness = self.registry(SessionHarness);
      const settings = self.registry(SessionSettings);
      function checkMain() {
        const current = settings.value;
        if (!current?.known || current.ended || current.main !== ROOT_MAIN || harness.value?.closing) {
          throw invalid("args", "Delegated conversation changed or ended");
        }
      }
      async function open(ctx: Context) {
        const h = await until(harness, value => value !== undefined, ctx);
        if (!h || h.closing) throw invalid("args", "Session unavailable");
        await h.ready(ctx);
        checkMain();
        return h.durable;
      }
      return {
        async submit({ name, key, text }, ctx) {
          const durable = await open(ctx);
          const conversation = await durable.conversation(main, ctx);
          if (!conversation) throw invalid("args", "No main conversation");
          const requestId = prefix + key;
          const draft = inputDraft({ kind: "plugin", plugin: delegates.name, name }, text, []);
          return conversation.commit(async tx => {
            const prior = await tx.submissionByRequest(main, requestId);
            if (prior) {
              const entry = prior.entry && (await tx.entry(prior.entry));
              const message = entry?.model?.[0];
              const part =
                message?.role === "user" && typeof message.content !== "string"
                  ? saidParts(message.content, entry)[0]
                  : undefined;
              return part?.type === "text" && part.text === text ? prior.id : -1;
            }
            // Pi keeps queued plugin inputs through Stop. Test and admit in the same commit, never queue.
            const live = await tx.doc(LiveDoc, main);
            if (live.run || live.compactions?.length || (await tx.doc(InboxDoc, main)).items.length) return 0;
            checkMain();
            return conversation.admit(tx, { ...draft, requestId, whenBusy: "reject" });
          }, ctx);
        },
        async inspect({ submission, wait }, ctx): Promise<Result> {
          const durable = await open(ctx);
          const task = await durable.submission(submission as SubmissionId, ctx);
          if (!task) throw invalid("args", "Unknown submission");
          let record = await task.status(ctx);
          if (record.conversationId !== main || !record.requestId?.startsWith(prefix) || record.type !== "input") {
            throw invalid("args", "Not a delegated input");
          }
          if (wait && (record.status === "placed" || record.status === "queued")) {
            const timeout = AbortSignal.timeout(wait * 1000);
            try {
              record = await task.wait(
                withAbortSignal(AbortSignal.any([timeout, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]), ctx),
              );
            } catch (error) {
              if (!timeout.aborted || ctx.abortSignal?.aborted) throw error;
              record = await task.status(ctx);
            }
          }
          checkMain();
          if (record.status === "unanswered")
            return { submission, state: record.reason === "aborted" ? "stopped" : "failed" };
          if (record.status !== "done" || record.type !== "input") return { submission, state: "working" };
          const id = record.answer;
          const entry = await durable.commit(tx => tx.entry(id), ctx);
          const message = entry?.model?.[0];
          if (message?.role !== "assistant") return { submission, state: "failed" };
          const answer = message.content.map(part => (part.type === "text" ? part.text : "")).join("");
          return { submission, state: "completed", answer };
        },
      };
    },
    { admit: (_, principal) => constant(principal.kind === "server" ? allow({}) : deny("Server only")) },
  );
});
