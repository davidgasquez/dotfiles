import { defineFacet, forbidden, invalid, until } from "@earendil-works/pi-roam/v1";
import {
  conversationId, conversationKey, INPUT_ENTRY, inputAuthor, inputMentions, saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import {
  admitBySessionAccess, AgentDoc, configure, type Cursor, type EntryId, type EntryRecord, InboxDoc, LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Edits } from "./plugin.ts";

// Only the person's words and chips, never the sender block or expanded file contents.
function originalParts(entry: EntryRecord): SendPart[] {
  const message = entry.model?.[0];
  if (message?.role !== "user" || typeof message.content === "string") throw invalid("args", "Not a prompt");
  const [body, extra] = saidParts(message.content, entry);
  if (body?.type !== "text" || extra) throw invalid("args", "Unsupported prompt content");
  const parts: SendPart[] = [];
  let from = 0;
  for (const { type, subject, label, at, end } of inputMentions(entry)) {
    if (at < from || body.text.slice(at, end) !== `@${label}`) throw invalid("args", "Invalid mention");
    if (from < at) parts.push(body.text.slice(from, at));
    parts.push({ kind: "mention", type, subject, label });
    from = end;
  }
  if (from < body.text.length) parts.push(body.text.slice(from));
  return parts;
}

export default defineFacet(host => {
  // One worker per session. Cover the gap between Durable's commit and the
  // server publishing setMain, even for different people. Bound the guard
  // in case the editing page disconnects before switching.
  let pending: { source: string; until: number } | undefined;
  host.serve(Edits, ({ conversation }, _principal, admitted, self) => {
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    const id = conversationId(conversation);

    return {
      async rewind({ entry }, ctx) {
        const principal = ctx.principal;
        if (!admitted.granted.has("send") || !admitted.granted.has("configure") || principal?.kind !== "person")
          throw forbidden("Editing requires Send and Configure.");
        const open = (await until(harness, value => !!value, ctx))!;
        function checkMain() {
          const current = settings.value;
          if (open.closing || !current?.known || current.ended || current.main !== conversation)
            throw invalid("args", "Conversation changed. Try again.");
        }
        await open.ready(ctx);
        checkMain();
        const source = await open.durable.conversation(id, ctx);
        if (!source) throw invalid("args", "Missing conversation");
        if (pending?.source === conversation && pending.until > Date.now())
          throw invalid("args", "An edit is already in progress.");
        let started: number | undefined;
        function logRewind(outcome: "success" | "error" | "cancelled") {
          if (started === undefined) return;
          const ms = Math.round(performance.now() - started);
          process.stderr.write(`david.edit-message: task=rewind outcome=${outcome} ms=${ms}\n`);
        }
        const guard = { source: conversation, until: Infinity };
        pending = guard;
        return source.commit(async tx => {
          // Scan the visible history, including inherited prompts. IDs are session-wide, not consecutive.
          const [target, before] = (await tx.scanEntries({ conversationId: id, maxEntryId: entry as EntryId }, 2)).items;
          const author = inputAuthor(target);
          if (target?.id !== entry || target.kind !== INPUT_ENTRY ||
              author?.kind !== "person" || author.person !== principal.person) throw forbidden("Not your prompt");
          // Check every agent in the same serialized transaction as the fork.
          // An idle main can have working subagents, even on an earlier branch.
          let cursor: Cursor | undefined;
          do {
            const page = await tx.scanConversations({}, 64, cursor);
            for (const agent of page.items) {
              const live = await tx.doc(LiveDoc, agent.id);
              const inbox = await tx.doc(InboxDoc, agent.id);
              if (live.run || live.compactions?.length || inbox.items.length)
                throw invalid("args", "Wait for Pi to finish first.");
            }
            cursor = page.next;
          } while (cursor);

          const parts = originalParts(target);
          const agent = await tx.doc(AgentDoc, id);
          // The fork includes its boundary. Editing the first entry needs a fresh top-level conversation.
          const options = { ownership: { kind: "ownerless" } } as const;
          checkMain();
          started = performance.now();
          const child = before ? await tx.forkConversation(id, before.id, options) : await tx.createConversation(options);
          await configure(tx, child.id, {
            model: agent.model ? { ...agent.model } : null,
            thinkingLevel: agent.thinkingLevel ?? null,
            compaction: agent.compaction ? { ...agent.compaction } : null,
          });
          checkMain();
          return { conversation: conversationKey(child.id), parts };
        }, ctx).then(result => {
          guard.until = Date.now() + 15_000;
          logRewind("success");
          return result;
        }, error => {
          guard.until = 0;
          logRewind(ctx.abortSignal?.aborted ? "cancelled" : "error");
          throw error;
        });
      },
    };
  }, { admit: admitBySessionAccess(Edits) });
});
