import { allow, constant, type Context, defineFacet, deny, PluginError, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import {
  type Conversation, type ConversationId, type Cursor, type EntryId, type EntryRecord,
  InboxDoc, LiveDoc, ROOT_CONVERSATION_ID, type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { duplicate, History, invalidCopy, messages } from "./plugin.ts";

// Only pin the tail in the idle check. Entries are immutable, so the source can keep working
// while we page through its visible branch, including inherited and pre-compaction entries.
async function readHistory(source: Conversation, maxEntryId: EntryId, ctx: Context) {
  const entries: EntryRecord[] = [];
  let bytes = 0;
  let cursor: Cursor | undefined;
  do {
    const page = await source.entries({ order: "ascending", maxEntryId }, 100, cursor, ctx);
    for (const entry of page.items) {
      // A single atomic import requires holding the whole history in memory on both sides of IPC.
      bytes += Buffer.byteLength(JSON.stringify(entry));
      if (bytes > 64 * 1024 * 1024) {
        throw new PluginError(duplicate.id("large"), "Conversation too large", { message: messages.message("large") });
      }
      entries.push(entry);
    }
    cursor = page.next;
  } while (cursor);
  return entries;
}

// A fork only works within one Durable session. Rebase the context boundaries and edits on the
// destination's own IDs; the source's tasks, inbox, provider state and usage ledger stay behind.
async function appendHistory(tx: Tx, entries: readonly EntryRecord[]) {
  const ids = new Map<EntryId, EntryId>();
  const mapped = (id: EntryId) => {
    const target = ids.get(id);
    if (!target) throw invalidCopy("missingEntry");
    return target;
  };
  for (const { id, kind, data, model, head, edits } of entries) {
    const next = await tx.appendEntry(ROOT_CONVERSATION_ID, {
      kind,
      ...(data !== undefined && { data }),
      ...(model && { model }),
      ...(head !== undefined && { head: head === id ? "self" : mapped(head) }),
      ...(edits && { edits: edits.map(edit => ({ ...edit, target: mapped(edit.target) })) }),
    });
    ids.set(id, next.id);
  }
}

export default defineFacet(host => {
  host.serve(History, (_params, _principal, _admitted, self) => {
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    async function main(operation: "snapshot" | "seed", ctx: Context) {
      const open = await until(harness, value => value !== undefined, ctx);
      if (!open || open.closing) throw invalidCopy("unavailable");
      // Seeding appends committed entries only. Don't wait for models, tools or prompt parts.
      if (operation === "snapshot") await open.ready(ctx);
      const current = await until(settings, value => value !== undefined, ctx);
      if (open.closing || !current?.known || current.ended) throw invalidCopy("unavailable");
      const conversation = await open.durable.conversation(conversationId(current.main), ctx);
      if (!conversation) throw invalidCopy("noConversation");
      return conversation;
    }
    async function idle(tx: Tx, id: ConversationId) {
      const live = await tx.doc(LiveDoc, id);
      const inbox = await tx.doc(InboxDoc, id);
      const current = settings.value;
      if (harness.value?.closing || !current?.known || current.ended || conversationId(current.main) !== id) {
        throw invalidCopy("changed");
      }
      if (live.run || live.compactions?.length || inbox.items.length) {
        throw new PluginError(duplicate.id("busy"), "Session busy", { message: messages.message("busy") });
      }
      return current;
    }
    return {
      async snapshot(_, ctx) {
        const source = await main("snapshot", ctx);
        const { tail, ...choices } = await source.commit(async tx => {
          const current = await idle(tx, source.id);
          const own = current.conversations.get(current.main);
          return {
            model: own?.model ?? current.model,
            location: own?.location === undefined ? current.location : own.location,
            ...(own?.compaction !== undefined && { compaction: own.compaction }),
            tail: await tx.latestEntryId(source.id),
          };
        }, ctx);
        return { ...choices, entries: tail ? await readHistory(source, tail, ctx) : [] };
      },
      async seed({ entries }, ctx) {
        const target = await main("seed", ctx);
        return target.commit(async tx => {
          const current = await idle(tx, target.id);
          if (current.main !== ROOT_MAIN || await tx.latestEntryId(target.id)) {
            throw invalidCopy("notEmpty");
          }
          await appendHistory(tx, entries as EntryRecord[]);
          return null;
        }, ctx);
      },
    };
  }, { admit: (_, principal) => constant(principal.kind === "server" ? allow({}) : deny("Server only")) });
});
