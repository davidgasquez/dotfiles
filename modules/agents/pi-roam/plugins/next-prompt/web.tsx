import { Composer, Notice } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, defineFacet, type SessionId, sessionOf, Translations, withAbortSignal, withTicks, Workspace } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { CodingRailActions } from "@earendil-works/pi-roam/v1/web/coding";
import { AutoAwesomeIcon, createPortal, pageHold, SubdirectoryArrowRightIcon, useHeld, useHost, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { next, Prediction, Retitle } from "./plugin.ts";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { PluginSettings } from "./settings.tsx";
import "./styles.css";

const read = ["offer"] as const;

function Part(props: ComposerButtonProps) {
  const { session, conversation } = props.where;
  return session && conversation ? <Follow key={session + ":" + conversation} session={session} {...props} /> : null;
}

function Follow({ session, focus, where }: ComposerButtonProps & { session: SessionId }) {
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

    // Never put the hint into the editable DOM. For a nonempty prompt, only
    // extend plain text at a collapsed end caret, preserving the user's casing.
    function suffix() {
      if (signal.aborted || !editor!.isConnected ||
          editor!.matches('[data-composing],[data-popup-open],[aria-controls],[aria-disabled=true],[aria-readonly=true]') ||
          panel!.querySelector('[data-composer-chat-mode=on],[data-composer-stop]')) return "";
      const value = actions.getValue();
      if (!value.length) return editor!.hasAttribute("data-empty") ? text : "";
      const draft = value[0];
      if (value.length !== 1 || typeof draft !== "string" || draft.length >= text.length ||
          text.slice(0, draft.length).toLowerCase() !== draft.toLowerCase()) return "";
      const selection = document.getSelection();
      if (!selection?.isCollapsed || !selection.rangeCount || !editor!.contains(selection.focusNode)) return "";
      const range = selection.getRangeAt(0).cloneRange();
      range.setStart(editor!, 0);
      // Leave room for the accept button and at least one visible character.
      if (range.toString() !== draft || range.getClientRects().length !== 1 ||
          range.getBoundingClientRect().right > editor!.getBoundingClientRect().right - 60) return "";
      return text.slice(draft.length);
    }
    function refresh() {
      if (!arrow || signal.aborted) return;
      const hint = suffix();
      if (hint) {
        editor!.dataset.nextPrompt = hint;
        if (!arrow.isConnected) editor!.after(arrow);
      } else {
        delete editor!.dataset.nextPrompt;
        arrow.remove();
      }
    }
    function accept(hint: string) {
      // The button prop's insert adds spaces, even in the middle of a word.
      if (actions.insert(hint, { at: "end" })) {
        dismiss();
        focus();
      }
    }
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" && event.key !== "Tab" && event.key !== "ArrowRight") return;
      // WebKit can clear isComposing before the final IME keydown.
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const hint = suffix();
      if (!hint || hint !== editor!.dataset.nextPrompt) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") dismiss();
      else accept(hint);
    }

    // Chat mode can change through a remapped shortcut as well as a tap.
    const changes = new MutationObserver(() => {
      if (panel.querySelector("[data-composer-chat-mode=on]")) dismiss();
      else refresh();
    });
    changes.observe(panel.querySelector("[data-composer-field]") ?? panel, {
      subtree: true, childList: true, characterData: true,
      attributeFilter: ["data-composer-chat-mode", "data-composing", "data-popup-open", "aria-controls", "data-empty"],
    });
    signal.addEventListener("abort", () => changes.disconnect(), { once: true });
    // Never dismiss on blur, hidden tabs or navigation. A remount reads the same
    // worker snapshot. The button and placeholder are outside the draft value.
    if (text) {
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
      arrow.addEventListener("click", () => {
        const hint = suffix();
        if (hint && hint === editor.dataset.nextPrompt) accept(hint);
      }, { signal });
      document.addEventListener("selectionchange", refresh, { signal });
      const resize = new ResizeObserver(refresh);
      resize.observe(editor);
      signal.addEventListener("abort", () => resize.disconnect(), { once: true });
      refresh();
    }
    return detach;
  }, [actions, focus, send, offer, writable, status.empty, t]);

  return <span hidden ref={marker} data-next-state={offer?.state ?? "idle"} />;
}

const messages = next.messages({
  en: { autorename: "Autorename", title: "Background Tasks", insert: "Insert suggestion (Tab or →)" },
});

const problems = {
  empty: "This session has no opening message to summarize.",
  no_answer: "Wait for the first complete answer, then try Autorename again.",
  model_unavailable: "The model selected in Background Tasks is not available in this session.",
  provider_error: "The background provider failed to generate a title.",
  invalid: "The background model returned an empty or unusable title.",
  timeout: "The title request timed out.",
  changed: "The session changed while generating its title.",
};

export default defineFacet((_host, self) => {
  // Menu actions hold the entire menu disabled until their promise settles.
  // Keep the request on the page instead, independent of the menu and open tab.
  let start: ((session: SessionId, expected: string) => void) | undefined;
  self.contribute(CodingRailActions, [{
    id: next.id("autorename"), title: messages.message("autorename"), icon: AutoAwesomeIcon, order: 30,
    appliesTo: row => row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name && row.presence.kind === "present",
    async run(row) { start?.(sessionOf(row.workspace), row.name); },
  }]);
  pageHold(self, function Autorename() {
    const host = useHost();
    const [failure, setFailure] = useState<{ text: string }>();
    useEffect(() => {
      if (!failure) return;
      const timer = setTimeout(() => setFailure(undefined), 8000);
      return () => clearTimeout(timer);
    }, [failure]);
    useLayoutEffect(() => {
      const active = new Set<SessionId>();
      const controller = new AbortController();
      start = (session, expected) => {
        if (active.has(session)) return;
        active.add(session);
        setFailure(undefined);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(50000)]);
        void host.root(async ctx => {
          const place = await ctx.get(Workspace, { workspace: session });
          if (!withTicks(place, "rename")) return "You can’t rename this session.";
          if (place.info.value.name !== expected) return;
          const task = withTicks(await ctx.get(Retitle, { session }), "send");
          if (!task) return "You can’t request a title here.";
          const result = await task.generate({}, ctx);
          if (signal.aborted || place.info.value.name !== expected) return;
          if ("problem" in result) return problems[result.problem];
          if (result.name !== expected) await withTicks(place, "rename")?.setName({ name: result.name }, ctx);
        }, withAbortSignal(signal, BACKGROUND_CONTEXT))
          .catch(() => signal.aborted ? problems.timeout : "Could not connect to the session or save its title.")
          .then(text => { if (text && !controller.signal.aborted) setFailure({ text }); })
          .finally(() => active.delete(session));
      };
      return () => { start = undefined; controller.abort(); };
    }, [host]);
    if (!failure) return null;
    return createPortal(<div data-autorename-error="">
      <Notice.Root defaultOpen live onClose={() => setFailure(undefined)} semantic="negative">
        <Notice.Icon />
        <Notice.Title>Autorename: {failure.text}</Notice.Title>
        <Notice.Close aria-label="Close" />
      </Notice.Root>
    </div>, document.body);
  });
  self.contribute(Translations, messages.translations);
  preferenceSection(self, {
    name: "next-prompt", title: messages.message("title"), icon: SubdirectoryArrowRightIcon, component: PluginSettings,
  });
  composerPart(self, { slot: "below", part: next.id("follow"), component: Part });
});
