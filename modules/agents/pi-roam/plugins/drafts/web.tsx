import { IconButton, SideNavigation } from "@earendil-works/elanor-react";
import { defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
  CloseIcon, Components, componentOf, createPortal, EditIcon, homePath, plugin, slotOf, useComponent, useHost,
  useLinkHref, useMessages, useNarrowViewport, usePageSlot, useScreenId,
} from "@earendil-works/pi-roam/v1/web";
import { LocalRows, type LocalRowsProps } from "../sidebar/contract.web.ts";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ComponentType, createContext, type ReactNode, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { type Draft, draftKey, hasContent, Index, preview, type Segment, selectDraft } from "./drafts.ts";
import { draftsPlugin, messages } from "./plugin.ts";
import styles from "./styles.module.css";

const drafts = plugin("david.drafts");
const index = drafts.pageSlot<Draft[]>("index", {
  initial: [], stored: { version: 1, schema: Index, evict: "last" },
});
// Freeze the row while editing; a brand new draft has no row until departure.
const editing = drafts.pageSlot<{ id: string; title: string | null } | null>("editing", { initial: null });

// Optional hooks provided by the local Roam build. On stock Roam there's no
// start scope and the rail stays empty; neither plugin takes over the composer.
type Store = {
  read: () => { value: readonly Segment[] };
  subscribe: (changed: () => void) => () => void;
  edit: (value: readonly []) => void;
};
type StoreProps = { draft: string; children: (store: Store) => ReactNode };
const DraftStore = { name: "pi.transcript.draft-store" };
type StartProps = { place: WorkspaceId; children: (draft: string, place?: WorkspaceId) => ReactNode };
const Start = drafts.component<StartProps>("start");

// A non-visual composer part sees the chosen workspace as it changes, even
// when the start screen was opened at Global or from the project's own view.
const Where = createContext<((place: WorkspaceId) => void) | null>(null);
function ObserveWhere({ where }: ComposerButtonProps) {
  const report = useContext(Where);
  useLayoutEffect(() => report?.(where.workspace), [report, where.workspace]);
  return null;
}

function StartScope(props: StartProps) {
  const Native = useComponent<StoreProps>(DraftStore);
  const rows = slotOf(useHost(), index);
  const ready = useSyncExternalStore(rows.subscribe, rows.ready);
  const screen = useScreenId();
  if (!Native) return props.children(`start/${props.place}`);
  if (!ready || !screen) return null;
  return <Native draft={`start/${props.place}`}>{legacy => (
    <Screen key={screen} {...props} screen={screen} Native={Native} legacy={legacy} />
  )}</Native>;
}

function Screen({ place, children, screen, Native, legacy }: StartProps & {
  screen: string; Native: ComponentType<StoreProps>; legacy: Store;
}) {
  const rows = slotOf(useHost(), index);
  // Resolve once. Editing, clearing, or changing the destination of this draft
  // must not remount its composer or reset its location and model picks.
  const [{ draft, fresh }] = useState(() =>
    selectDraft(rows.read(), place, screen, new URLSearchParams(location.search).get("draft"), hasContent(legacy.read().value)));
  const key = draftKey(draft);
  return <Native draft={key}>{store => (
    <Watch draft={draft} fresh={fresh} store={store}>{children(key, draft.where)}</Watch>
  )}</Native>;
}

function Watch({ draft, fresh, store, children }: {
  draft: Draft; fresh: boolean; store: Store; children: ReactNode;
}) {
  const host = useHost();
  const [where, setWhere] = useState(draft.where);
  useLayoutEffect(() => {
    const current = slotOf(host, editing);
    current.set({ id: draft.id, title: fresh ? null : preview(store.read().value) });
    return () => current.remove();
  }, [host, draft, fresh, store]);
  useLayoutEffect(() => {
    const rows = slotOf(host, index);
    const sync = () => {
      const before = rows.read();
      const known = before.find(row => row.id === draft.id);
      if (!hasContent(store.read().value)) {
        if (known) rows.set(before.filter(row => row !== known));
      } else if (!known) rows.set([{ ...draft, where }, ...before]);
      else if (known.where !== where) rows.set(before.map(row => row === known ? { ...row, where } : row));
    };
    sync();
    return store.subscribe(sync);
  }, [host, draft, where, store]);
  return <Where.Provider value={setWhere}>{children}</Where.Provider>;
}

function Drafts({ lists, children }: LocalRowsProps) {
  const Native = useComponent<StoreProps>(DraftStore);
  const [rows] = usePageSlot(index);
  const [active] = usePageSlot(editing);
  const visible = rows.filter(row => row.id !== active?.id || active.title !== null);
  const groups = Map.groupBy(visible, row => row.where);
  return <>
    {children(new Set(groups.keys()))}
    {Native && Array.from(groups, ([where, drafts]) => {
      const list = lists.get(where);
      if (!list) return null;
      return createPortal(drafts.map(row => (
        <Native key={row.id} draft={draftKey(row)}>{store => (
          <DraftRow row={row} store={store} title={active?.id === row.id ? active.title : null} />
        )}</Native>
      )), list, where);
    })}
  </>;
}

function DraftRow({ row, store, title }: { row: Draft; store: Store; title: string | null }) {
  const host = useHost();
  const { t } = useMessages(messages);
  const href = useLinkHref();
  const narrow = useNarrowViewport();
  const line = useSyncExternalStore(store.subscribe, () => title ?? preview(store.read().value));
  // Upload-only drafts don't survive a reload. Clear stale index entries too.
  useLayoutEffect(() => {
    if (!hasContent(store.read().value)) slotOf(host, index).set(rows => rows.filter(item => item.id !== row.id));
  }, [host, row.id, store, line]);
  const discard = t("discard", line);
  const path = `${homePath(["~new", row.where], CodingApp)}&draft=${encodeURIComponent(row.id)}`;
  return (
    <SideNavigation.Item className={styles.row} data-draft-row={row.id}>
      <SideNavigation.Link active={title !== null} href={href(path)} iconStart={<EditIcon />} title={line}
        className={styles.link} aria-label={t("open", line)} data-draft-open="">
        <span className={styles.preview}>{line}</span>
      </SideNavigation.Link>
      <IconButton data-draft-discard="" className={styles.discard} hierarchy="tertiary" density={narrow ? "default" : "compact"}
        aria-label={discard} title={discard} onClick={() => store.edit([])}>
        <CloseIcon />
      </IconButton>
    </SideNavigation.Item>
  );
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(Components, [componentOf(Start, StartScope), componentOf(LocalRows, Drafts)]);
  composerPart(self, { slot: "below", part: draftsPlugin.id("where"), component: ObserveWhere });
});
