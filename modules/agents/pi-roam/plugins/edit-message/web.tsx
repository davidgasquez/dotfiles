import { Composer, IconButton, Message } from "@earendil-works/elanor-react";
import { defineFacet, type JsonValue, type SessionId, uuidv7, withTicks } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { createPortal, EditIcon, plugin, slotOf, useAction, useHost } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import type { MentionChip } from "@earendil-works/pi-roam/v1/web/mentions";
import { composerPart, type ComposerButtonProps, type ComposerSegment } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { edit, Edits } from "./plugin.ts";
import "./styles.css";

type Source = { session: SessionId; conversation: ConversationKey };
const drafts = plugin(edit.name).pageSlot<ComposerSegment[] | null>("drafts", { initial: null });

// Roam has no action slot on committed user rows. Scope the portals to this composer's
// transcript; only use the row key for addressing, never read message text from the DOM.
function Pencils({ session, conversation }: Source) {
  const marker = useRef<HTMLSpanElement>(null);
  const agent = useSessionAgent(session, ["main", "conversations"]);
  const active = agent.kind === "ready" && agent.held.data.main === conversation && !!agent.held.can.configure &&
    !agent.held.data.conversations.rows.some(row => row.run.kind === "busy");
  const configure = agent.kind === "ready" ? agent.held.can.configure : undefined;
  const host = useHost();
  const action = useAction(configure);
  const composer = Composer.useActions<MentionChip>();

  // Each conversation has its own draft. Only the new composer on this page takes the prompt.
  useEffect(() => {
    const draft = slotOf(host, drafts, `${session}/${conversation}`);
    const parts = draft.read();
    if (!parts) return;
    draft.remove();
    composer.insert(parts, { at: "end" });
    composer.focus({ at: "end" });
  }, [host, session, conversation, composer]);

  function rewind(entry: number) {
    if (!configure) return;
    void action.run(ctx => host.root(async root => {
      const service = withTicks(await root.get(Edits, { session, conversation }), "configure");
      if (!service) throw new Error("Cannot edit this message.");
      const { conversation: next, parts } = await service.rewind({ entry }, root);
      const sender = withTicks(await root.get(AgentConversation, { session, conversation: next }), "send");
      if (!sender) throw new Error("Cannot send to this session.");
      // setMain can mount the new composer before its call returns.
      const draft = slotOf(host, drafts, `${session}/${next}`);
      draft.set(parts.map(part => typeof part === "string" ? part :
        { ...part, subject: part.subject as JsonValue, id: uuidv7() }));
      try {
        await configure.setMain({ conversation: next }, root);
      } catch (error) {
        draft.remove();
        throw error;
      }
    }, ctx));
  }

  const [rows, setRows] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const zone = marker.current?.closest("[data-attach-drop]");
    if (!active || !zone) return;
    const find = () => {
      const selector = `[data-transcript="${conversation}"] [data-row-key^="e:"] [data-transcript-user="own"]`;
      // Chat-only rows have a footer; widget inputs have their own entry renderer.
      setRows([...zone.querySelectorAll<HTMLElement>(selector)].filter(row =>
        !row.closest("[data-transcript-entry]") && !row.querySelector(":scope > :nth-child(2):not([data-edit-actions])")));
    };
    const observer = new MutationObserver(changes => {
      if (changes.some(change => [...change.addedNodes, ...change.removedNodes].some(node =>
        node instanceof Element && (node.matches("[data-row-key]") || node.querySelector("[data-row-key]"))))) find();
    });
    observer.observe(zone, { childList: true, subtree: true });
    find();
    return () => observer.disconnect();
  }, [active, conversation]);
  return <>
    <span hidden ref={marker} />
    {action.error && <span role="alert">{action.error}</span>}
    {active && rows.map(row => {
      const entry = Number(row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey?.slice(2));
      return entry > 0 && createPortal(<Message.Actions data-edit-actions="">
        <IconButton data-edit-message={entry} hierarchy="tertiary" density="default"
          title="Edit message (rewinds the shared chat)" aria-label="Edit message"
          disabled={action.pending} onClick={() => rewind(entry)}>
          <EditIcon />
        </IconButton>
      </Message.Actions>, row, String(entry));
    })}
  </>;
}

function Part({ where: { session, conversation } }: ComposerButtonProps) {
  return session && conversation ? <Pencils key={`${session}/${conversation}`} session={session} conversation={conversation} /> : null;
}

export default defineFacet((_host, self) => {
  composerPart(self, { slot: "footer", part: edit.id("pencils"), component: Part });
});
