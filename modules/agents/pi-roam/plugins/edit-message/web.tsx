import { Composer, IconButton, Message } from "@earendil-works/elanor-react";
import { defineFacet, type JsonValue, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { createPortal, EditIcon, ErrorLine, plugin, slotOf, useAction, useHeld, useHost } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import type { MentionChip } from "@earendil-works/pi-roam/v1/web/mentions";
import { composerPart, type ComposerButtonProps, type ComposerSegment } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { edit, Edits } from "./plugin.ts";
import "./styles.css";

type Source = { session: SessionId; conversation: ConversationKey };
const NO_READ = [] as const;
const drafts = plugin(edit.name).pageSlot<ComposerSegment[] | null>("drafts", { initial: null });

// Roam has no action slot on committed user rows. Scope the portals to this composer's
// transcript; only use the row key for addressing, never read message text from the DOM.
function Pencils({ session, conversation }: Source) {
  const marker = useRef<HTMLTemplateElement>(null);
  const agent = useSessionAgent(session, ["main", "conversations"]);
  const data = agent.kind === "ready" ? agent.held.data : undefined;
  const busy = data?.conversations.rows.some(row => row.run.kind === "busy");
  const main = data?.main;
  const configure = agent.kind === "ready" ? agent.held.can.configure : undefined;
  const hold = useHeld(Edits, configure && main === conversation ? { session, conversation } : undefined, NO_READ);
  const service = hold.kind === "ready" && hold.held.can.send ? hold.held.can.configure : undefined;
  const active = !!service && !busy;
  const current = useRef(false);
  useLayoutEffect(() => {
    current.current = active;
    return () => { current.current = false; };
  }, [active]);
  const host = useHost();
  const action = useAction(service);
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
    if (!configure || !service || !current.current) return;
    void action.run(async ctx => {
      const { conversation: next, parts } = await service.rewind({ entry }, ctx);
      // setMain has no compare-and-set. Recheck the live view just before the switch.
      if (!current.current) throw new Error("Conversation changed. Try again.");
      // setMain can mount the new composer before its call returns.
      const draft = slotOf(host, drafts, `${session}/${next}`);
      draft.set(parts.map(part => typeof part === "string" ? part :
        { ...part, subject: part.subject as JsonValue, id: uuidv7() }));
      try {
        await configure.setMain({ conversation: next }, ctx);
      } catch (error) {
        draft.remove();
        throw error;
      }
    });
  }

  const [rows, setRows] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const zone = marker.current?.closest("[data-attach-drop]");
    if (!active || !zone) { setRows([]); return; }
    const find = () => {
      const selector = `[data-transcript="${conversation}"] [data-row-key^="e:"] [data-transcript-user="own"]`;
      // Chat-only rows have a footer; widget inputs have their own entry renderer.
      setRows([...zone.querySelectorAll<HTMLElement>(selector)].filter(row =>
        !row.closest("[data-transcript-entry]") && !row.querySelector(":scope > :nth-child(2):not([data-edit-actions])")));
    };
    const observer = new MutationObserver(changes => {
      const selector = "[data-transcript-user], [data-row-key]";
      if (changes.some(change => change.type === "attributes" ||
        [...change.addedNodes, ...change.removedNodes].some(node => node instanceof Element &&
          (node.matches(selector) || node.querySelector(selector))))) find();
    });
    observer.observe(zone, { childList: true, subtree: true, attributeFilter: ["data-transcript-user", "data-row-key", "data-transcript"] });
    find();
    return () => observer.disconnect();
  }, [active, conversation]);
  return <>
    <template hidden data-edit-marker="" ref={marker} />
    <ErrorLine text={action.error} />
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
  composerPart(self, { slot: "below", part: edit.id("pencils"), component: Part });
});
