import { Composer } from "@earendil-works/elanor-react";
import { defineFacet, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { createPortal, Popover, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef, useState } from "react";
import { annotations, messages } from "./plugin.ts";
import styles from "./styles.module.css";

// Roam's native quote chip keeps long selections compact and sends them as Markdown.
type Quote = { kind: "quote"; id: string; label: string; text: string };
type Passage = { text: string; range: Range; contextElement: Element; getBoundingClientRect(): DOMRect };
const answer = "[data-transcript-answer] [data-transcript-markdown]";

function quote(text: string): Quote {
  const label = text.replace(/\s+/g, " ");
  return {
    kind: "quote", id: `quote:${uuidv7()}`, text,
    label: label.length > 80 ? `${label.slice(0, 79).replace(/[\uD800-\uDBFF]$/, "")}…` : label,
  };
}

// A cloned range is live. A streamed update or virtualized row can collapse it.
function bounds(range: Range) {
  if (range.collapsed || !range.commonAncestorContainer.isConnected) return;
  const rect = range.getBoundingClientRect();
  return rect.width && rect.height ? rect : undefined;
}

// A passage is also the popup anchor. Keep the original bounds as a fallback
// while a disappearing selection closes the note.
function selectedPassage(pane: Element, conversation: string): Passage | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0).cloneRange();
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const contextElement = element?.closest(answer);
  if (!contextElement || !pane.contains(contextElement)) return;
  if (contextElement.closest<HTMLElement>("[data-transcript]")?.dataset.transcript !== conversation) return;
  const text = selection.toString().trim();
  const rect = bounds(range);
  if (!text || !rect) return;
  return { text, range, contextElement, getBoundingClientRect: () => bounds(range) ?? rect };
}

function Annotate({ conversation }: { conversation: string }) {
  const marker = useRef<HTMLTemplateElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const composer = Composer.useActions<Quote>();
  const { t } = useMessages(messages);
  const popup = usePopup();
  const { open, onOpenChange } = popup;
  const [passage, setPassage] = useState<Passage>();

  useEffect(() => {
    const pane = marker.current?.closest<HTMLElement>("[data-attach-drop]");
    if (!pane) return;
    // Only a selection gesture can open the note. Toolbar presses can leave the
    // old selection intact, as can Escape followed by a bare Shift.
    let pointer: number | undefined;
    let extending = false;
    const select = () => {
      const next = selectedPassage(pane, conversation);
      if (!next) return;
      setPassage(next);
      onOpenChange(true);
    };
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    pane.addEventListener("pointerdown", event => {
      const target = event.target;
      pointer = undefined;
      if (event.button !== 0 || !(target instanceof Element) || !target.closest(answer) ||
          target.closest("button, input, textarea")) return;
      // Dismiss the previous note before the drag, not on the click after it.
      onOpenChange(false);
      pointer = event.pointerId;
    }, options);
    window.addEventListener("pointerup", event => {
      if (event.pointerId === pointer) select();
      pointer = undefined;
    }, options);
    window.addEventListener("pointercancel", () => { pointer = undefined; }, options);
    window.addEventListener("keydown", event => {
      if (event.key === "Shift") extending = false;
      if (event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key)) extending = true;
    }, options);
    window.addEventListener("keyup", event => {
      if (event.key === "Shift" && extending) {
        extending = false;
        select();
      }
    }, options);
    return () => controller.abort();
  }, [conversation, onOpenChange]);

  useEffect(() => {
    if (!open) {
      setPassage(undefined);
      return;
    }
    if (!passage) return;
    const { range, contextElement } = passage;
    const scroller = contextElement.closest("[data-transcript-scroller]");
    const check = () => {
      if (!contextElement.contains(range.commonAncestorContainer) || !bounds(range)) onOpenChange(false);
    };
    const observer = new MutationObserver(check);
    observer.observe(contextElement, { childList: true, characterData: true, subtree: true });
    // Resize also reports when the entire answer is hidden or unmounted.
    const resize = new ResizeObserver(check);
    resize.observe(contextElement);
    // Keep Copy native. Move focus early enough for the first key (including
    // a dead key or IME start) to reach the note, even over a focused link.
    function startTyping(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (target !== document.body && target !== scroller && !(target instanceof Element &&
          contextElement.contains(target) && !target.closest("input, textarea, [contenteditable=true]"))) return;
      const paste = !event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v";
      const typing = !event.ctrlKey && !event.metaKey && (!event.altKey || event.key === "Dead") &&
        (event.key.length === 1 || event.key === "Dead" || event.key === "Process" || event.keyCode === 229);
      if (typing || paste) input.current?.focus({ preventScroll: true });
    }
    document.addEventListener("keydown", startTyping);
    return () => {
      observer.disconnect();
      resize.disconnect();
      document.removeEventListener("keydown", startTyping);
      const highlight = CSS.highlights?.get("david-annotation");
      if (highlight?.delete(range) && !highlight.size) CSS.highlights.delete("david-annotation");
    };
  }, [open, passage, onOpenChange]);

  // Popover.Portal leaves focus guards beside it. Mount the whole popup
  // outside the composer so those guards never open its empty bottom row.
  return <>
    <template hidden ref={marker} className={styles.marker} />
    {createPortal(<Popover.Root popup={popup}>
      {passage && <Popover.Portal>
        <Popover.Positioner side="bottom" sideOffset={16} anchor={passage}>
          <Popover.Popup className={styles.note} data-annotation="" initialFocus={false} finalFocus={false}>
            <textarea ref={input} rows={1} placeholder={t("placeholder")} aria-label={t("label")} enterKeyHint="done"
              onFocus={() => {
                if (!CSS.highlights) return;
                const current = CSS.highlights.get("david-annotation");
                if (current) current.add(passage.range);
                else CSS.highlights.set("david-annotation", new Highlight(passage.range));
              }}
              onInput={({ currentTarget: field }) => {
                if (CSS.supports("field-sizing", "content")) return;
                field.style.height = "auto";
                field.style.height = field.scrollHeight + "px";
              }}
              onKeyDown={event => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault();
                const note = event.currentTarget.value.trim();
                if (note && composer.insert([quote(passage.text), `\n${note}`], { at: "end", startLine: true })) {
                  onOpenChange(false);
                }
              }} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>}
    </Popover.Root>, document.body)}
  </>;
}

function Part({ where: { session, conversation } }: ComposerButtonProps) {
  const { disabled, readOnly } = Composer.useStatus();
  return session && conversation && !disabled && !readOnly
    ? <Annotate key={`${session}/${conversation}`} conversation={conversation} /> : null;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "below", part: annotations.id("input"), component: Part });
});
