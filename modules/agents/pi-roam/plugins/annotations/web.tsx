import { Composer } from "@earendil-works/elanor-react";
import { defineFacet, uuidv7 } from "@earendil-works/pi-roam/v1";
import { Popover, usePopup } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { annotations } from "./plugin.ts";
import "./styles.css";

// Roam's native quote chip keeps long selections compact and sends them as Markdown.
type Quote = { kind: "quote"; id: string; label: string; text: string };
type Passage = { text: string; range: Range; contextElement: Element };

function quote(text: string): Quote {
  const label = text.replace(/\s+/g, " ");
  return {
    kind: "quote", id: `quote:${uuidv7()}`, text,
    label: label.length > 80 ? `${label.slice(0, 79).replace(/[\uD800-\uDBFF]$/, "")}…` : label,
  };
}

function Annotate({ conversation }: { conversation: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const composer = Composer.useActions<Quote>();
  const popup = usePopup();
  const { open, onOpenChange } = popup;
  const [passage, setPassage] = useState<Passage>();

  useEffect(() => {
    const pane = marker.current?.closest<HTMLElement>("[data-attach-drop]");
    if (!pane) return;
    const select = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
      const range = selection.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const element = node instanceof Element ? node : node.parentElement;
      const body = element?.closest("[data-transcript-answer] [data-transcript-markdown]");
      if (!body || !pane.contains(body) || body.closest<HTMLElement>("[data-transcript]")?.dataset.transcript !== conversation) return;
      const text = selection.toString().trim();
      if (!text) return;
      setPassage({ text, range: range.cloneRange(), contextElement: body });
      onOpenChange(true);
    };
    const controller = new AbortController();
    const { signal } = controller;
    pane.addEventListener("pointerup", event => { if (event.button === 0) select(); }, { signal });
    pane.addEventListener("keyup", event => { if (event.key === "Shift") select(); }, { signal });
    return () => controller.abort();
  }, [conversation, onOpenChange]);

  useLayoutEffect(() => {
    if (!open && passage) return setPassage(undefined);
    if (!passage) return;
    // Leave the browser selection intact for Copy. Focus on keydown so the browser
    // delivers the first typed character to the note without us replaying it.
    const scroller = passage.contextElement.closest("[data-transcript-scroller]");
    function startTyping(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.target !== document.body && event.target !== scroller) return;
      const paste = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v";
      const typing = !event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1;
      if (typing || paste) input.current?.focus({ preventScroll: true });
    }
    document.addEventListener("keydown", startTyping);
    return () => {
      document.removeEventListener("keydown", startTyping);
      CSS.highlights?.delete("david-annotation");
    };
  }, [open, passage]);

  return <>
    <span hidden ref={marker} />
    {open && passage && <Popover.Root popup={popup}>
      <Popover.Portal>
        <Popover.Positioner side="bottom" sideOffset={16} anchor={{
          contextElement: passage.contextElement,
          getBoundingClientRect: () => passage.range.getBoundingClientRect(),
        }}>
          <Popover.Popup data-annotation="" aria-label="Add context" initialFocus={false} finalFocus={false}>
            <textarea ref={input} rows={1} placeholder="Add context…" aria-label="Add context" enterKeyHint="done"
              onFocus={() => CSS.highlights?.set("david-annotation", new Highlight(passage.range))}
              onKeyDown={event => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                const note = event.currentTarget.value.trim();
                if (note && composer.insert([quote(passage.text), `\n${note}`], { at: "end", startLine: true })) {
                  onOpenChange(false);
                }
              }} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>}
  </>;
}

function Part({ where: { session, conversation } }: ComposerButtonProps) {
  const { disabled, readOnly } = Composer.useStatus();
  return session && conversation && !disabled && !readOnly
    ? <Annotate key={`${session}/${conversation}`} conversation={conversation} /> : null;
}

export default defineFacet((_host, self) => {
  composerPart(self, { slot: "footer", part: annotations.id("input"), component: Part });
});
