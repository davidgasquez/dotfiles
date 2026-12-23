import { Button, IconButton, Message } from "@earendil-works/elanor-react";
import { defineFacet, type JsonValue, type SessionId, uuidv7, withTicks } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, type SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { createPortal, EditIcon, pageHold, plugin, useAction, useHeld, useHost, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { Composer, composerPart, type ComposerButtonProps, type ComposerHandle } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { edit, Edits } from "./plugin.ts";
import "./styles.css";

type Source = { session: SessionId; conversation: ConversationKey };
type Target = Source & { entry: number };
const editing = plugin(edit.name).pageSlot<Target | null>("editing", { initial: null });

// Roam has no action slot on committed user rows. Scope the portals to this composer's
// transcript; only use the row key for addressing, never read message text from the DOM.
function Pencils({ session, conversation }: Source) {
  const marker = useRef<HTMLSpanElement>(null);
  const agent = useSessionAgent(session, ["main", "conversations"]);
  const active = agent.kind === "ready" && agent.held.data.main === conversation && !!agent.held.can.configure &&
    !agent.held.data.conversations.rows.some(row => row.run.kind === "busy");
  const [, select] = usePageSlot(editing);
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
    {active && rows.map(row => {
      const entry = Number(row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey?.slice(2));
      return entry > 0 && createPortal(<Message.Actions data-edit-actions="">
        <IconButton data-edit-message={entry} hierarchy="tertiary" density="default"
          title="Edit message" aria-label="Edit message" onClick={() => select({ session, conversation, entry })}>
          <EditIcon />
        </IconButton>
      </Message.Actions>, row, String(entry));
    })}
  </>;
}

function Part({ where: { session, conversation } }: ComposerButtonProps) {
  return session && conversation ? <Pencils key={`${session}/${conversation}`} session={session} conversation={conversation} /> : null;
}

function Editor({ target, close }: { target: Target; close: () => void }) {
  const { session, conversation, entry } = target;
  const dialog = useRef<HTMLDialogElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const host = useHost();
  const agent = useSessionAgent(session, ["main"]);
  const configure = agent.kind === "ready" ? agent.held.can.configure : undefined;
  const hold = useHeld(Edits, { session, conversation }, []);
  const service = hold.kind === "ready" ? hold.held.can.configure : undefined;
  const load = useAction(service);
  const [source, setSource] = useState<{ parts: SendPart[]; latest: number }>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const cancelled = useRef(false);
  const [requestId] = useState(uuidv7);
  const child = useRef<ConversationKey>(undefined);

  useLayoutEffect(() => { dialog.current!.showModal(); }, []);
  useEffect(() => {
    if (!service) return;
    void load.run(ctx => service.original({ entry }, ctx)).then(result => {
      if (result.kind === "done") setSource(result.value);
    });
  }, [service, entry, load.run]);
  useLayoutEffect(() => {
    if (!source) return;
    const { parts } = source;
    if (parts.length === 1 && typeof parts[0] === "string") composer.current!.fill(parts[0]);
    else composer.current!.insert(parts.map(part => typeof part === "string" ? part :
      { ...part, subject: part.subject as JsonValue, id: uuidv7() }));
  }, [source]);

  function cancel() {
    if (sending.current) return;
    cancelled.current = true;
    composer.current?.fill("");
    close();
  }
  const unavailable = hold.kind === "failed" || hold.kind === "unavailable" || (hold.kind === "ready" && !service);
  return <dialog data-message-editor="" ref={dialog} aria-label="Edit message" onCancel={event => { event.preventDefault(); cancel(); }}>
    <div><strong>Edit message</strong><Button hierarchy="tertiary" disabled={busy} onClick={cancel}>Cancel</Button></div>
    <p>Resending continues from here. Later messages leave the active chat for everyone. Files stay as they are.</p>
    {source ? <Composer ref={composer} draft={`${edit.name}/${requestId}`} where={{ workspace: session, session, conversation }}
      slots={["attach", "suggestions"]} send={async (parts, _, ctx) => {
        // A send waiting for an upload can arrive after the dialog is cancelled.
        if (cancelled.current) return;
        if (agent.kind !== "ready" || (agent.held.data.main !== conversation && agent.held.data.main !== child.current)) {
          throw new Error("Conversation changed. Reopen the edit.");
        }
        if (sending.current || !service || !configure) throw new Error("Cannot edit this message right now.");
        sending.current = true;
        setBusy(true);
        try {
          child.current ??= await service.fork({ entry, latest: source.latest }, ctx);
          const next = child.current;
          await host.root(async root => {
            const sender = withTicks(await root.get(AgentConversation, { session, conversation: next }), "send");
            if (!sender) throw new Error("Cannot send to this session.");
            await configure.setMain({ conversation: next }, root);
            await sender.submit({ parts: [...parts], whenBusy: "followUp", requestId }, root);
          }, ctx);
          close();
        } finally {
          sending.current = false;
          setBusy(false);
        }
      }} /> : <p role="status">{load.error ?? (unavailable ? "Cannot edit this message." : "Loading…")}</p>}
  </dialog>;
}

// Keep the editor (and any refused send) alive when setMain replaces the session composer.
function Dialog() {
  const [target, select] = usePageSlot(editing);
  return target && <Editor target={target} close={() => select(null)} />;
}

export default defineFacet((_host, self) => {
  composerPart(self, { slot: "footer", part: edit.id("pencils"), component: Part });
  pageHold(self, Dialog);
});
