import { Composer } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, defineFacet, Translations, type SessionId } from "@earendil-works/pi-roam/v1";
import { SubdirectoryArrowRightIcon, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef } from "react";
import { next, Prediction } from "./plugin.ts";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { PluginSettings } from "./settings.tsx";
import "./styles.css";

const read = ["offer"] as const;

function Part(props: ComposerButtonProps) {
  const { session, conversation } = props.where;
  return session && conversation ? <Follow key={session + ":" + conversation} session={session} {...props} /> : null;
}

function Follow({ session, insert, focus, where }: ComposerButtonProps & { session: SessionId }) {
  const { t } = useMessages(messages);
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
    const panel = marker.current?.closest<HTMLElement>("[data-main-foot]");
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
      dismiss();
      insert(text);
      focus();
    }
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" && event.key !== "Tab" && event.key !== "ArrowRight") return;
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.ctrlKey ||
          event.metaKey || event.altKey || event.repeat || !ready()) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") dismiss();
      else accept();
    }

    // Chat mode can change through a remapped shortcut as well as a tap.
    const chatMode = new MutationObserver(() => {
      if (panel.querySelector("[data-composer-chat-mode=on]")) dismiss();
    });
    // The control itself can mount late or be replaced when sharing changes.
    chatMode.observe(panel.querySelector("[data-composer-field]") ?? panel, {
      subtree: true, childList: true, attributeFilter: ["data-composer-chat-mode"],
    });
    signal.addEventListener("abort", () => chatMode.disconnect(), { once: true });
    // Never dismiss on blur, hidden tabs or navigation. A remount reads the same
    // worker snapshot. The button and placeholder are outside the draft value.
    if (status.empty && text) {
      editor.addEventListener("keydown", key, { signal });
      arrow = document.createElement("button");
      arrow.type = "button";
      arrow.dataset.nextAccept = "";
      const touch = matchMedia("(pointer: coarse)");
      const label = () => { arrow!.textContent = touch.matches ? "→" : "Tab"; };
      label();
      touch.addEventListener("change", label, { signal });
      arrow.title = t("insert") + ": " + text;
      arrow.setAttribute("aria-label", arrow.title);
      arrow.setAttribute("aria-keyshortcuts", "Tab ArrowRight");
      arrow.addEventListener("mousedown", event => event.preventDefault(), { signal });
      arrow.addEventListener("click", () => { if (ready()) accept(); }, { signal });
      editor.dataset.nextPrompt = text;
      editor.after(arrow);
    }
    return detach;
  }, [actions, focus, insert, send, offer, writable, status.empty, t]);

  return <span hidden ref={marker} data-next-state={offer?.state ?? "idle"} />;
}

const messages = next.messages({
  en: { title: "Background Tasks", insert: "Insert suggestion (Tab or →)" },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  preferenceSection(self, {
    name: "next-prompt", title: messages.message("title"), icon: SubdirectoryArrowRightIcon, component: PluginSettings,
  });
  composerPart(self, { slot: "below", part: next.id("follow"), component: Part });
});
