import { contribute, defineFacet, until, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationId, INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import {
  defineExtension,
  type EntryRecord,
  GenerationTask,
  hook,
  type Models,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { autoTitle } from "./plugin.ts";
import { defaultName, generateTitle } from "./title.ts";

// Ignore old conversations on reload/restart, drawn inputs, and expanded attachments.
export function firstText(entries: readonly EntryRecord[], since: number): string | undefined {
  const entry = entries.find((item) => inputAuthor(item) !== undefined);
  if (entry?.kind !== INPUT_ENTRY || inputAuthor(entry)?.kind !== "person") return;
  const message = entry.model?.[0];
  if (message?.role !== "user" || message.timestamp < since || typeof message.content === "string") return;
  const part = saidParts(message.content, entry)[0];
  if (part?.type === "text") return part.text.trim();
}

export default defineFacet((host) => {
  contribute(host, autoTitle.id("worker"), (self) => {
    const since = Date.now();
    const sessions = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    const pending = self.writable<Models | undefined>(undefined);
    let checked = false;

    // Only signal the background routine. The agent never waits for a lookup or a model call.
    self.contribute(HarnessPlugins, [
      defineExtension({
        name: autoTitle.id("first-message"),
        hooks: [
          hook(GenerationTask, {
            beforeRequest(_request, api) {
              if (!checked && api.conversationId === ROOT_CONVERSATION_ID) {
                checked = true;
                pending.set(api.models);
              }
              return undefined;
            },
          }),
        ],
      }),
    ]);

    self.on(pending, async ({ value: models }, ctx) => {
      if (!models) return;
      pending.set(undefined);
      try {
        const open = sessions.value;
        const now = settings.value;
        const here = open?.objects?.here;
        if (
          !open ||
          open.closing ||
          !here ||
          !now?.known ||
          now.ended ||
          conversationId(now.main) !== ROOT_CONVERSATION_ID
        )
          return;
        const rename = withTicks(here, "rename");
        const choice = now.conversations.get(now.main)?.model ?? now.model;
        if (!rename || !choice) return;
        const model = models.getModel(choice.provider, choice.model);
        if (!model) return;
        const root = await open.durable.conversation(ROOT_CONVERSATION_ID, ctx);
        if (!root) return;
        const page = await root.entries({ order: "ascending" }, 8, undefined, ctx);
        const text = firstText(page.items, since);
        if (!text) return;

        // The built-in rename runs concurrently. Only replace its exact result.
        const expected = defaultName(text);
        await until(here.info, (info) => info.name === expected, withAbortSignal(AbortSignal.timeout(3000), ctx));
        const signal = AbortSignal.any([
          AbortSignal.timeout(20000),
          ...(ctx.abortSignal ? [ctx.abortSignal] : []),
        ]);
        const name = await generateTitle(models, model, text, signal);
        if (!name || name === expected || signal.aborted || open.closing || here.info.value.name !== expected)
          return;
        await rename.setName({ name }, ctx);
      } catch {
        // Best effort: never retry a paid request or interfere with the chat.
      }
    });
  });
});
