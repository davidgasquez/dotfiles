import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { defineFacet, Pi } from '@earendil-works/pi-roam/v1';
import { CodingApp } from '@earendil-works/pi-roam/v1/coding';
import { SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { createPortal, FolderOpenIcon, pageHold, PersonAddIcon, useNames, useNarrowViewport, usePageView } from '@earendil-works/pi-roam/v1/web';
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { watchRegion } from './watch.ts';
import { Rail } from './rail.tsx';
import { SessionRows } from './session-rows.tsx';
import './frappe.css';

// Follow the same personal preference and device fallback as the stylesheet.
const system = matchMedia('(prefers-color-scheme: dark)');
const forced = matchMedia('(forced-colors: active)');
function isDark() {
  const mode = document.documentElement.dataset.colorScheme;
  return !forced.matches && (mode === 'dark' || (!mode && system.matches));
}
function subscribe(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributeFilter: ['data-color-scheme'] });
  for (const media of [system, forced]) media.addEventListener('change', update);
  return () => {
    observer.disconnect();
    for (const media of [system, forced]) media.removeEventListener('change', update);
  };
}

// Annotate a single Chat tab. The real tab still owns focus, drag, context menu,
// and keyboard handling. Never replace the tab bar or move any of Roam's nodes.
type Slots = { band: HTMLElement; tab: HTMLElement; invite: HTMLButtonElement | null; label?: string | null };
function Header({ id, name, project }: { id: string; name: string; project?: string }) {
  const [slots, setSlots] = useState<Slots | null>(null);
  useLayoutEffect(() => {
    const selector = `[data-coding-session="${CSS.escape(id)}"]`;
    let frame: HTMLElement | null = null;
    const observer = new MutationObserver(find);
    // Observe the paths to the tab and Share, not the editor or the message list.
    // A replacement of any container on either path rebinds the observers.
    function path(node: Element) {
      for (let p = node.parentElement; p; p = p.parentElement) {
        observer.observe(p, { childList: true });
        if (p === frame) break;
      }
    }
    function find() {
      observer.disconnect();
      const band = frame?.querySelector<HTMLElement>('[data-pane-tabs][data-pane-solo="transcript"]');
      const tab = band?.querySelector<HTMLElement>('[data-pane-tab] [role="tab"]');
      const body = band?.nextElementSibling;
      const dock = body?.querySelector<HTMLElement>('[data-main-foot]');
      const invite = dock?.querySelector<HTMLButtonElement>('button[data-coding-here-share]') ?? null;
      if (frame && band && tab && dock) {
        path(tab);
        // Observe band attributes too (observe on the same node replaces the earlier options).
        observer.observe(band, { childList: true, attributeFilter: ['data-pane-solo'] });
        path(dock);
        observer.observe(dock, { childList: true });
        const line = dock.firstElementChild;
        if (line && !line.matches('[data-composer], [data-composer-below]')) {
          observer.observe(line, { childList: true, subtree: true, attributeFilter: ['data-coding-here-share', 'aria-label'] });
        }
      } else if (frame) {
        // Follow split/merge and the return to solo Chat without observing
        // edits or transcript updates in the bodies of other tabs.
        const bands = frame.querySelectorAll('[data-pane-tabs]');
        for (const strip of bands) {
          path(strip);
          observer.observe(strip, { attributeFilter: ['data-pane-solo'] });
        }
        // Broader discovery only until a missing piece mounts.
        if (!bands.length) observer.observe(frame, { childList: true, subtree: true });
        if (band && !tab) observer.observe(band, { childList: true, subtree: true, attributeFilter: ['data-pane-solo'] });
        if (body && !dock) observer.observe(body, { childList: true, subtree: true });
      }
      const label = invite?.getAttribute('aria-label');
      setSlots(old => !band || !tab ? null : old?.band === band && old.tab === tab && old.invite === invite && old.label === label
        ? old : { band, tab, invite, label });
    }
    const stop = watchRegion(selector, node => {
      frame = node;
      find();
    });
    return () => { observer.disconnect(); stop(); };
  }, [id]);
  // Keep the duplicate-title rule local to the title slot. Matching :has()
  // on the whole chrome frame taints later keystrokes after a rail collapse.
  const titleBand = slots?.band;
  useLayoutEffect(() => {
    const title = titleBand?.closest('[data-bar="row"]')?.querySelector('[data-title-bar-slot="title"]');
    if (!titleBand || !title) return;
    const sync = () => title.toggleAttribute('data-ctp-crumb', titleBand.hasAttribute('data-top-band'));
    const observer = new MutationObserver(sync);
    observer.observe(titleBand, { attributeFilter: ['data-top-band'] });
    sync();
    return () => { observer.disconnect(); title.removeAttribute('data-ctp-crumb'); };
  }, [titleBand]);
  // Style the actual Share chip only while its usable proxy is mounted. A
  // sibling :has() across the tab strip and pane invalidates every row.
  const proxied = slots?.label ? slots.invite : null;
  useLayoutEffect(() => {
    if (!proxied) return;
    proxied.setAttribute('data-ctp-proxied', '');
    return () => proxied.removeAttribute('data-ctp-proxied');
  }, [proxied]);
  if (!slots) return null;
  const { tab, band, invite, label } = slots;
  return <>
    {createPortal(<span data-ctp-path="" title={project ? `${project} / ${name}` : name}>
      <FolderOpenIcon /><span>{project ?? 'No project'}</span><span aria-hidden="true">/</span><bdi>{name}</bdi>
    </span>, tab)}
    {invite && label && createPortal(<button type="button" data-ctp-invite="" aria-label={label} title={label}
      onClick={() => invite.isConnected && invite.hasAttribute('data-coding-here-share') && invite.click()}><PersonAddIcon /></button>, band)}
  </>;
}

function SessionHeader({ page }: { page: Extract<ReturnType<typeof usePageView>, { kind: "app" }> }) {
  const names = useNames();
  const narrow = useNarrowViewport();
  if (narrow) return null;
  const session = page.path.at(-1);
  if (!session || session.kind !== SessionWorkspace.name) return null;
  const parent = page.path.at(-2);
  const project = parent && parent.kind !== Pi.name ? names.place(parent.kind, parent.name) : undefined;
  return <Header key={session.workspace} id={session.workspace} project={project} name={names.place(session.kind, session.name)} />;
}

// Match the page Pi keeps drawn while the next session is loading.
// Otherwise each click briefly unmounts the whole rail, resets inherited
// tokens on <html> and then repeats the work on arrival.
function Coding() {
  const page = useDrawnPage(usePageView());
  if (page.kind !== 'app' || page.app.id !== CodingApp) return null;
  return <><Rail page={page} /><SessionRows /><SessionHeader page={page} /></>;
}
function Theme() {
  return useSyncExternalStore(subscribe, isDark) ? <Coding /> : null;
}
export default defineFacet((_host, self) => pageHold(self, Theme));
