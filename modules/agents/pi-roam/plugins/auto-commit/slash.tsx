import { Composer } from "@earendil-works/elanor-react";
import type { FacetSelf, SessionId } from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { messages as transcript } from "@earendil-works/pi-roam/v1/transcript";
import { type Command, plugin, useCommand, useKeyMatch, useMessages, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type ComposerButtonProps, type TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef } from "react";
import { CommitIcon } from "./commit-icon.tsx";
import { autoCommit, messages } from "./plugin.ts";

export const commit: Command = {
  id: autoCommit.id("commit"), title: messages.message("label"), icon: CommitIcon, keys: ["ctrl+shift+g"],
};

export const commitSlot = plugin(autoCommit.name).pageSlot<"off" | "busy" | "ready">("availability", { initial: "off" });

// Follow the person's current Send and Queue bindings, not a hardcoded Enter.
const send = { id: "pi.transcript.send", title: transcript.message("sendCommand") };
const queue = { id: "pi.transcript.queue", title: transcript.message("queueCommand") };
const other = { id: "pi.transcript.send-other", title: transcript.message("sendOtherCommand") };

function slotKey({ session, conversation }: ComposerButtonProps["where"]) {
  return session && conversation ? `${session}:${conversation}` : "";
}

function commandText(parts: readonly unknown[]) {
  const text = parts[0];
  return parts.length === 1 && typeof text === "string" && text.trimEnd() === "/commit" ? text : null;
}

function Completion({ query, report, where }: TextSourceProps) {
  const { t } = useMessages(messages);
  const [state] = usePageSlot(commitSlot, slotKey(where));
  const hint = t(state === "busy" ? "busy" : "hint");
  useEffect(() => {
    const score = rankLabel(query, "commit");
    const items = (state === "ready" || state === "busy") && score > 0
      ? [{ key: "commit", label: "commit", insert: "/commit ", hint, score }] : [];
    report({ query, items, done: true });
  }, [query, report, state, hint]);
  return null;
}

// Roam exposes completion sources but no custom slash send handlers. Catch only
// this exact text in the main editor, never a draft with chips or a chat message.
type Choose = (session: SessionId, conversation: string) => void;

function Slash({ where, choose }: ComposerButtonProps & { choose: Choose }) {
  const marker = useRef<HTMLTemplateElement>(null);
  const actions = Composer.useActions();
  const isSend = useKeyMatch(send);
  const isQueue = useKeyMatch(queue);
  const isOther = useKeyMatch(other);
  const { t } = useMessages(messages);
  const exact = Composer.useValue(parts => commandText(parts) !== null);
  const [state] = usePageSlot(commitSlot, slotKey(where));
  // Bind inside the transcript's command scope, never over a sheet.
  const { session, conversation } = where;
  useCommand(commit, state === "ready" && session && conversation ? () => choose(session, conversation) : undefined);
  useEffect(() => {
    if (!session || !conversation || (state !== "ready" && state !== "busy")) return;
    const panel = marker.current?.closest("[data-main-foot]")?.querySelector<HTMLElement>(":scope > [data-composer]");
    const editor = panel?.querySelector<HTMLElement>("[data-message]");
    if (!panel || !editor) return;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    const chat = () => !!panel.querySelector("[data-composer-chat-mode=on]");
    const ask = (event: Event, toAgent = !chat()) => {
      if (!toAgent || event.defaultPrevented ||
          editor.matches("[data-composing],[aria-disabled=true],[aria-readonly=true]")) return;
      const text = commandText(actions.getValue());
      if (!text) return;
      event.preventDefault();
      event.stopPropagation();
      if (state === "busy") return;
      actions.insert("", { at: { start: 0, end: text.length } });
      choose(session, conversation);
    };
    editor.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229 || editor.hasAttribute("data-popup-open")) return;
      if (isQueue(event) || (isSend(event) && !matchMedia("(pointer: coarse)").matches)) ask(event);
      else if (isOther(event)) ask(event, chat());
    }, options);
    // The trigger owns the open menu; its items live in a portal. A click at
    // the end of a long press belongs to the menu, not to the send button.
    document.addEventListener("click", event => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = panel.querySelector("[data-composer-send]");
      if (!button) return;
      if (!button.closest("[data-popup-open]")) {
        if (button.contains(target)) ask(event);
        return;
      }
      const item = target.closest<HTMLElement>("[data-composer-send-as], [data-composer-send-to]");
      if (!item) return;
      ask(event, item.dataset.composerSendTo ? item.dataset.composerSendTo === "agent" : !chat());
      if (event.defaultPrevented) item.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }, options);
    return () => controller.abort();
  }, [actions, session, conversation, state, choose, isSend, isQueue, isOther]);
  const paused = exact && state === "busy";
  return <><template hidden ref={marker} data-commit-marker="" />{paused && <span role="status">{t("busy")}</span>}</>;
}

export function registerSlash(self: FacetSelf, choose: Choose) {
  composerPart(self, {
    slot: "suggestions", part: autoCommit.id("commands"), trigger: { character: "/", position: "start" },
    completes: { kind: "text", title: transcript.message("commandsTitle"), source: Completion },
  });
  composerPart(self, { slot: "below", part: autoCommit.id("slash"), component: props => <Slash {...props} choose={choose} /> });
}
