import { type Context, defineFacet, forbidden, invalid, until } from "@earendil-works/pi-roam/v1";
import {
  conversationId, conversationKey, INPUT_ENTRY, inputAuthor, inputMentions, saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import {
  admitBySessionAccess, AgentDoc, configure, type EntryId, type EntryRecord, InboxDoc, LiveDoc, type Tx,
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
  host.serve(Edits, ({ conversation }, principal, _admitted, self) => {
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    const id = conversationId(conversation);

    async function withPrompt<T>(
      entry: number, ctx: Context,
      use: (tx: Tx, target: EntryRecord, before: EntryRecord | undefined, latest: EntryId) => T | Promise<T>,
    ) {
      const open = await until(harness, value => !!value, ctx);
      await open!.ready(ctx);
      const source = await open!.durable.conversation(id, ctx);
      if (!source) throw invalid("args", "Missing conversation");
      return source.commit(async tx => {
        // Scan the visible history, including inherited prompts. IDs are session-wide, not consecutive.
        const [target, before] = (await tx.scanEntries({ conversationId: id, maxEntryId: entry as EntryId }, 2)).items;
        const author = inputAuthor(target);
        if (target?.id !== entry || target.kind !== INPUT_ENTRY || principal?.kind !== "person" ||
            author?.kind !== "person" || author.person !== principal.person) throw forbidden("Not your prompt");
        const latest = (await tx.latestEntryId(id))!;
        const live = await tx.doc(LiveDoc, id);
        const inbox = await tx.doc(InboxDoc, id);
        const current = settings.value;
        if (!current?.known || current.ended || current.main !== conversation) throw invalid("args", "Conversation changed. Reopen the edit.");
        if (live.run || live.compactions?.length || inbox.items.length) throw invalid("args", "Wait for Pi to finish first.");
        return use(tx, target, before, latest);
      }, ctx);
    }

    return {
      original: ({ entry }, ctx) => withPrompt(entry, ctx, (_, target, _before, latest) => ({
        parts: originalParts(target), latest,
      })),
      fork: ({ entry, latest }, ctx) => withPrompt(entry, ctx, async (tx, _, before, current) => {
        if (current !== latest) throw invalid("args", "Conversation changed. Reopen the edit.");
        const agent = await tx.doc(AgentDoc, id);
        // The fork includes its boundary. Editing the first entry needs a fresh top-level conversation.
        const options = { ownership: { kind: "ownerless" } } as const;
        const child = before ? await tx.forkConversation(id, before.id, options) : await tx.createConversation(options);
        if (agent.model) await configure(tx, child.id, {
          model: { ...agent.model }, thinkingLevel: agent.thinkingLevel ?? null,
        });
        return conversationKey(child.id);
      }),
    };
  }, { admit: admitBySessionAccess(Edits) });
});
