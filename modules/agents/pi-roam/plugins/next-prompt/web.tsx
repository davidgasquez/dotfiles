import { Composer } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import { pageHold, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef } from "react";
import { next, Prediction } from "./plugin.ts";
import { PluginSettings } from "./settings.tsx";
import "./styles.css";

const read = ["offer"] as const;

function Part(props: ComposerButtonProps) {
  const { session, conversation } = props.where;
  return session && conversation ? <Follow key={session + ":" + conversation} session={session} {...props} /> : null;
}

function Follow({ session, insert, focus, where }: ComposerButtonProps & { session: SessionId }) {
  const main = useMainConversation(session);
  const marker = useRef<HTMLSpanElement>(null);
  const actions = Composer.useActions();
  const status = Composer.useStatus();
  const active = main.kind === "ready" && main.main === where.conversation;
  const hold = useHeld(Prediction, active ? { session } : undefined, read);
  const offer = hold.kind === "ready" ? hold.held.data.offer : undefined;
  const send = hold.kind === "ready" ? hold.held.can.send : undefined;
  const declined = useRef<number | undefined>(undefined);
  const writable = !status.disabled && !status.readOnly;

  useLayoutEffect(() => {
    if (!offer || !send || !writable || !offer.turn || declined.current === offer.turn ||
        (offer.state !== "pending" && offer.state !== "ready")) return;
    const { turn, text } = offer;
    const panel = marker.current?.closest<HTMLElement>("[data-main-foot] > [data-composer]");
    const editor = panel?.querySelector<HTMLElement>("[data-message]");
    if (!panel || !editor) return;
    const controller = new AbortController();
    const { signal } = controller;
    let arrow: HTMLButtonElement | undefined;

    function detach() {
      controller.abort();
      arrow?.remove();
      delete editor!.dataset.nextPrompt;
    }
    function dismiss() {
      if (signal.aborted) return;
      declined.current = turn;
      detach();
      void send!.dismiss({ turn }, BACKGROUND_CONTEXT).catch(() => {});
    }
    if (panel.querySelector("[data-composer-chat-mode=on]")) return dismiss();
    const composing = editor.hasAttribute("data-composing");
    // Keep the grace-period opt-out for drafts, but never discard a ready hint
    // just because the user is editing. status.empty reruns this effect on erase.
    if (offer.state === "pending" && (!status.empty || composing)) return dismiss();
    // Send resets the controlled value before Elanor updates its editor in the
    // parent layout effect. A user deletion already emptied the editor itself.
    if (status.empty && !composing && actions.getValue().length) return dismiss();

    function ready() {
      return !signal.aborted && editor!.isConnected &&
        editor!.matches('[data-empty]:not([data-composing],[data-popup-open],[aria-controls],[aria-disabled=true],[aria-readonly=true])') &&
        actions.getValue().length === 0 && !panel!.querySelector('[data-composer-chat-mode=on],[data-composer-stop]');
    }
    function accept() {
      if (!text || !ready()) return;
      dismiss();
      insert(text);
      focus();
    }
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.ctrlKey ||
          event.metaKey || event.altKey || event.repeat) return;
      if (event.key === "Escape") {
        if (editor!.matches('[data-popup-open],[aria-controls]')) return;
        if (arrow && ready()) { event.preventDefault(); event.stopPropagation(); }
        dismiss();
      } else if (arrow && (event.key === "Tab" || event.key === "ArrowRight") && ready()) {
        event.preventDefault();
        event.stopPropagation();
        accept();
      }
    }

    panel.querySelector("[data-composer-chat-mode]")?.addEventListener("click", dismiss, { signal });
    editor.addEventListener("keydown", key, { signal });
    // Never dismiss on blur, hidden tabs or navigation. A remount reads the same
    // worker snapshot. The button and placeholder are outside the draft value.
    if (status.empty && text) {
      arrow = document.createElement("button");
      arrow.type = "button";
      arrow.dataset.nextAccept = "";
      const touch = matchMedia("(pointer: coarse)");
      const label = () => { arrow!.textContent = touch.matches ? "→" : "Tab"; };
      label();
      touch.addEventListener("change", label, { signal });
      arrow.title = "Insert suggestion (Tab or →): " + text;
      arrow.setAttribute("aria-label", arrow.title);
      arrow.setAttribute("aria-keyshortcuts", "Tab ArrowRight");
      arrow.addEventListener("mousedown", event => event.preventDefault());
      arrow.addEventListener("click", accept);
      editor.dataset.nextPrompt = text;
      editor.after(arrow);
    }
    return detach;
  }, [actions, focus, insert, send, offer, writable, status.empty]);

  return <span hidden ref={marker} data-next-state={offer?.state} />;
}

export default defineFacet((_host, self) => {
  pageHold(self, PluginSettings);
  composerPart(self, { slot: "footer", part: next.id("follow"), component: Part });
});
