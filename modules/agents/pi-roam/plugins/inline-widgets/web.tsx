import { Button, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, Translations, idOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import {
  type Access, componentOf, Components, createPortal, OpenInFullIcon, useAction, useMessages, useThing, useThings,
} from "@earendil-works/pi-roam/v1/web";
import { AnswerFoot, type AnswerFootProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { widgetFences, widgetStart } from "./fences.ts";
import { useLayoutEffect, useEffect, useEffectEvent, useRef, useState } from "react";
import { messages } from "./plugin.ts";
import { connectPreview, measure } from "./theme.ts";
import styles from "./widget.module.css";

type Read = Access<typeof WidgetKind.contract, "read">;
type Slot = {target: HTMLElement; session: SessionId; widget: string; version: number};

// The native footer mounts after streaming. Place React portals in matching
// code snippets without replacing any Markdown nodes or watching the page.
function Footer(props: AnswerFootProps) {
  return <>
    {widgetStart.test(props.answer.markdown) && <Slots key={props.answer.key} markdown={props.answer.markdown} />}
    <props.BuiltIn {...props} />
  </>;
}

function Slots({markdown}: {markdown: string}) {
  const marker = useRef<HTMLSpanElement>(null);
  const [slots, setSlots] = useState<Slot[]>([]);
  useLayoutEffect(() => {
    const answer = marker.current?.closest("[data-transcript-answer]");
    const host = answer?.closest<HTMLElement>("[data-coding-session],[data-transcript-session]");
    const session = host?.dataset.codingSession ?? host?.dataset.transcriptSession;
    if (!answer || !session) return;
    // Index just the small reference-shaped snippets. Keep source order for repeated
    // contents, including non-widget fences that happen to show the same id.
    const blocks = widgetFences(markdown);
    const snippets = new Map<string, HTMLElement[]>();
    for (const {code} of blocks) snippets.set(code, []);
    for (const el of answer.querySelectorAll<HTMLElement>('[data-transcript-markdown] [data-code-snippet]')) {
      const code = el.querySelector('pre code')?.textContent;
      if (code) snippets.get(code)?.push(el);
    }
    const found: Slot[] = [];
    for (const {code, pinned, ref} of blocks) {
      const target = snippets.get(code)?.shift();
      if (target && pinned) found.push({target, session: session as SessionId, ...ref});
    }
    setSlots(found);
  }, [markdown]);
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
  const { t } = useMessages(messages);
  return <div style={{height: 'min(280px, 80vh)'}}><small>{t("loading")}</small></div>;
}

function Widget({session, widget, version}: {session: SessionId; widget: string; version: number}) {
  const { t } = useMessages(messages);
  const list = useThings(session, {kind: WidgetKind, from: "here"});
  const row = list.kind === "ready" ? list.rows.find(item =>
    item.thing === widget && !item.hidden
  ) : undefined;
  const hold = useThing(WidgetKind, session, row && idOf(WidgetKind, row), ["newest"] as const);
  const side = useSessionSide();
  if (list.kind === "loading" || (row && hold.kind === "loading")) return <Placeholder />;
  if (!row || hold.kind !== "ready" || !hold.held.can.read || version > hold.held.data.newest.version)
    return <small>{t("unavailable")}</small>;

  return <div className={styles.widget}>
    <Preview read={hold.held.can.read} version={version} title={row.name} />
    {side && <IconButton className={styles.expand} density="compact" hierarchy="secondary" onClick={() => side.open(row.thing)}
      aria-label={t("expand")} title={t("expand")}>
      <OpenInFullIcon />
    </IconButton>}
  </div>;
}

function Preview({read, version, title}: {read: Read; version: number; title: string}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(280);
  const { t } = useMessages(messages);
  const retried = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{read: Read; url?: string}>();
  const request = useEffectEvent(useAction(read).overlap);
  useEffect(() => {
    let current = true;
    void request(ctx => read.frame({version}, ctx)).then(answer => {
      if (current) setLoaded(answer.kind === "done" ? {read, url: answer.value.url} : {read});
    });
    return () => { current = false; };
  }, [read, version, attempt]);

  // A spent ticket gets one automatic replacement per user attempt.
  function retry() {
    setHeight(280);
    setLoaded(undefined);
    setAttempt(n => n + 1);
  }
  useLayoutEffect(() => {
    if (!iframe.current) return;
    return connectPreview(iframe.current, measure, {
      resize(h) { setHeight(Math.max(60, Math.min(780, Math.ceil(h)))); },
      reload() {
        if (retried.current) return setLoaded({read});
        retried.current = true;
        retry();
      },
      report(errors) { void request(ctx => read.report({version, errors}, ctx)); },
    });
  }, [loaded, read, version, attempt]);

  if (loaded?.read !== read) return <Placeholder />;
  if (!loaded.url) return <small>
    {t("unavailable")}{" "}
    <Button density="compact" hierarchy="secondary" onClick={() => { retried.current = false; retry(); }}>
      {t("retry")}
    </Button>
  </small>;
  return <iframe ref={iframe} key={loaded.url} title={title} src={loaded.url}
    style={{height}} sandbox="allow-scripts" referrerPolicy="no-referrer" />;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(Components, [componentOf(AnswerFoot, Footer, {replaces: true})]);
});
