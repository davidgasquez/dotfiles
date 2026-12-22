import { defineFacet, idOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import {
  type Access, componentOf, Components, createPortal, OpenInFullIcon, useAction, useThing, useThings,
} from "@earendil-works/pi-roam/v1/web";
import { AnswerFoot, type AnswerFootProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { widgetFences } from "./fences.ts";
import { useLayoutEffect, useEffect, useEffectEvent, useRef, useState } from "react";
import { parseReference } from "./reference.ts";
import { installTheme, sendTheme, watchTheme } from "./theme.ts";
import styles from "./widget.module.css";

type Read = Access<typeof WidgetKind.contract, "read">;
type Slot = {target: HTMLElement; session: SessionId; widget: string; version: number};

// The native footer mounts after streaming. Place React portals in matching
// code snippets without replacing any Markdown nodes or watching the page.
function Footer(props: AnswerFootProps) {
  return <>
    {/^(?:```|~~~)widget\s*$/m.test(props.answer.markdown) && <Slots key={props.answer.key} answerKey={props.answer.key} markdown={props.answer.markdown} />}
    <props.BuiltIn {...props} />
  </>;
}

function Slots({answerKey, markdown}: {answerKey: string; markdown: string}) {
  const marker = useRef<HTMLSpanElement>(null);
  const [slots, setSlots] = useState<Slot[]>([]);
  useLayoutEffect(() => {
    const answer = marker.current?.closest("[data-transcript-answer]");
    const host = answer?.closest<HTMLElement>("[data-coding-session],[data-transcript-session]");
    const session = host?.dataset.codingSession ?? host?.dataset.transcriptSession;
    if (!answer || !session) return;
    // Index just the small reference-shaped snippets. Keep source order for repeated
    // contents, including non-widget fences that happen to show the same id.
    const snippets = new Map<string, HTMLElement[]>();
    for (const el of answer.querySelectorAll<HTMLElement>('[data-transcript-markdown] [data-code-snippet]')) {
      const code = el.querySelector('pre code')?.textContent;
      if (!code || !parseReference(code)) continue;
      const matches = snippets.get(code) ?? [];
      matches.push(el);
      snippets.set(code, matches);
    }
    const found: Slot[] = [];
    if (snippets.size) for (const block of widgetFences(session, answerKey, markdown).fences) {
      const target = snippets.get(block.code)?.shift();
      if (!target || !block.pinned) continue;
      const ref = parseReference(block.code);
      if (ref) found.push({target, session: session as SessionId, ...ref});
    }
    setSlots(found);
  }, [answerKey, markdown]);
  return <>
    <span ref={marker} hidden />
    {slots.map(({target, ...props}, i) => createPortal(
      <Near {...props} />, target, [props.session, props.widget, props.version, i].join('/')
    ))}
  </>;
}

// Reserve the initial frame height while off screen. Do not mount the Widget
// (including its holds and single-use frame request) until it approaches the viewport.
// Once mounted, scrolling away never resets an interactive widget.
function Near(props: Omit<Slot, 'target'>) {
  const box = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (show || !box.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        observer.disconnect();
        setShow(true);
      }
    }, {root: box.current.closest("[data-transcript-scroller]"), rootMargin: "420px 0px"});
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [show]);
  return <div ref={box} className={styles.slot}>
    {show ? <Widget {...props} /> : <Placeholder />}
  </div>;
}

function Placeholder() {
  return <div style={{height: 'min(280px, 80vh)'}}><small>Loading widget…</small></div>;
}

function Widget({session, widget, version}: {session: SessionId; widget: string; version: number}) {
  const list = useThings(session, {kind: WidgetKind});
  const row = list.kind === "ready" ? list.rows.find(item =>
    item.from === null && item.thing === widget && !item.hidden && item.letIn
  ) : undefined;
  const hold = useThing(WidgetKind, session, row && idOf(WidgetKind, row), ["newest"] as const);
  const side = useSessionSide();
  if (list.kind === "loading" || (row && hold.kind === "loading")) return <Placeholder />;
  if (!row || hold.kind !== "ready" || !hold.held.can.read || version > hold.held.data.newest.version)
    return <small>Widget unavailable</small>;

  return <div className={styles.widget}>
    <Preview read={hold.held.can.read} version={version} title={row.name} />
    {side && <button className={styles.expand} type="button" onClick={() => side.open(row.thing)}
      aria-label="Open widget in side pane" title="Open widget in side pane">
      <OpenInFullIcon />
    </button>}
  </div>;
}

// Theme and height only. Never forward pi.send, state, presence or agent run requests.
const measure = `
  let previousHeight;
  const report = () => {
    const body = document.body;
    const bottom = body.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(body).marginBottom) || 0);
    const height = Math.ceil(bottom);
    if (height === previousHeight) return;
    previousHeight = height;
    parent.postMessage({channel: "david.inline-widgets.height", height}, "*");
  };
  new ResizeObserver(report).observe(document.body);
  report();
`;

function Preview({read, version, title}: {read: Read; version: number; title: string}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(280);
  const [loaded, setLoaded] = useState<{read: Read; url?: string}>();
  const request = useEffectEvent(useAction(read).overlap);
  useEffect(() => {
    let current = true;
    void request(ctx => read.frame({version}, ctx)).then(answer => {
      if (current) setLoaded(answer.kind === "done" ? {read, url: answer.value.url} : {read});
    });
    function resize(event: MessageEvent) {
      if (!iframe.current || event.source !== iframe.current.contentWindow ||
          event.data?.channel !== "david.inline-widgets.height") return;
      const h = event.data.height;
      if (Number.isFinite(h)) setHeight(Math.max(60, Math.min(780, Math.ceil(h))));
    }
    window.addEventListener("message", resize);
    return () => {
      current = false;
      window.removeEventListener("message", resize);
    };
  }, [read, version]);

  useEffect(() => {
    if (iframe.current) return watchTheme(iframe.current);
  }, [loaded, read]);

  if (loaded?.read !== read) return <Placeholder />;
  if (!loaded.url) return <small>Widget unavailable</small>;
  return <iframe ref={iframe} key={loaded.url} title={title} src={loaded.url}
    style={{height}} sandbox="allow-scripts" referrerPolicy="no-referrer"
    onLoad={({currentTarget: frame}) => {
      frame.contentWindow?.postMessage({
        channel: "pi.html-widgets", kind: "run", id: "inline-preview", code: installTheme + measure,
      }, "*");
      sendTheme(frame);
    }} />;
}

export default defineFacet((_host, self) => {
  self.contribute(Components, [componentOf(AnswerFoot, Footer, {replaces: true})]);
});
