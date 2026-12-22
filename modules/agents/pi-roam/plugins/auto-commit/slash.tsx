import { Composer } from "@earendil-works/elanor-react";
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { messages as transcript } from "@earendil-works/pi-roam/v1/transcript";
import { plugin, useKeyMatch, useMessages, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type ComposerButtonProps, type TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef } from "react";
import { autoCommit, messages } from "./plugin.ts";

export const commitSlot = plugin(autoCommit.name).pageSlot<"off" | "busy" | "ready" | "asking">("dialog", { initial: "off" });

// Follow the person's current Send and Queue bindings, not a hardcoded Enter.
const send = { id: "pi.transcript.send", title: transcript.message("sendCommand") };
const queue = { id: "pi.transcript.queue", title: transcript.message("queueCommand") };

function commandText(parts: readonly unknown[]) {
  const text = parts[0];
  return parts.length === 1 && typeof text === "string" && text.trimEnd() === "/commit" ? text : null;
}

function Completion({ query, report, where }: TextSourceProps) {
  const { t } = useMessages(messages);
  const [state] = usePageSlot(commitSlot, `${where.session}:${where.conversation}`);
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
function Slash({ where }: ComposerButtonProps) {
  const marker = useRef<HTMLSpanElement>(null);
  const actions = Composer.useActions();
  const isSend = useKeyMatch(send);
  const isQueue = useKeyMatch(queue);
  const { t } = useMessages(messages);
  const exact = Composer.useValue(parts => commandText(parts) !== null);
  const [state, setDialog] = usePageSlot(commitSlot, `${where.session}:${where.conversation}`);
  useEffect(() => {
    if (!where.session || !where.conversation || (state !== "ready" && state !== "busy")) return;
    const panel = marker.current?.closest<HTMLElement>("[data-main-foot] > [data-composer]");
    const editor = panel?.querySelector<HTMLElement>("[data-message]");
    if (!panel || !editor) return;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    const ask = (event: Event) => {
      if (event.defaultPrevented || panel.querySelector("[data-composer-chat-mode=on]") ||
          editor.matches("[data-composing],[aria-disabled=true],[aria-readonly=true]")) return;
      const text = commandText(actions.getValue());
      if (!text) return;
      event.preventDefault();
      event.stopPropagation();
      if (state === "busy") return;
      actions.insert("", { at: { start: 0, end: text.length } });
      setDialog("asking");
    };
    editor.addEventListener("keydown", event => {
      if (event.repeat || event.isComposing) return;
      if (isQueue(event) || (isSend(event) && !matchMedia("(pointer: coarse)").matches)) ask(event);
    }, options);
    panel.addEventListener("click", event => {
      if (event.target instanceof Element && event.target.closest("[data-composer-send]")) ask(event);
    }, options);
    return () => controller.abort();
  }, [actions, where.session, where.conversation, state, setDialog, isSend, isQueue]);
  const paused = exact && state === "busy";
  return <span ref={marker} hidden={!paused} role="status">{paused && t("busy")}</span>;
}

export function registerSlash(self: FacetSelf) {
  composerPart(self, {
    slot: "suggestions", part: autoCommit.id("commands"), trigger: { character: "/", position: "start" },
    completes: { kind: "text", title: transcript.message("commandsTitle"), source: Completion },
  });
  composerPart(self, { slot: "footer", part: autoCommit.id("slash"), component: Slash });
}
