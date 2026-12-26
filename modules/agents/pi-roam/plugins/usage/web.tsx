import { IconButton, Meter, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, type ThingId, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
  command, createPortal, RefreshIcon, SheetFrame, useAction, useCommand, useHeld, useMe, useMessages, useSheet, useTargetNames,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect, useLayoutEffect, useState } from "react";
import { History, Limits, messages, usage } from "./plugin.ts";
import { type Group, summarize, tokens } from "./stats.ts";
import styles from "./usage.module.css";

const showUsage = { id: usage.id("show"), title: messages.message("usage"), icon: Gauge };

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  command(self, showUsage);
  self.contribute(CodingRailSections, [
    { slot: "body", part: usage.id("section"), order: 100, component: UsageSection },
  ]);
});

function Gauge() {
  return <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 15a6.25 6.25 0 1 1 10 0Z M10 11.25l3-3.5" />
    <circle cx="10" cy="11.25" r=".75" fill="currentColor" />
  </svg>;
}

function UsageSection() {
  const me = useMe();
  return me?.kind === "person" && me.owner ? <UsageButton /> : null;
}

// Coding has no footer action slot. Keep the native button and its tab stop before Inbox,
// which Coding remounts on collapse or moves into the shared phone menu.
function beforeInbox(button: HTMLButtonElement) {
  const foot = button.parentElement!;
  const place = () => {
    const next = foot.querySelector("[data-coding-inbox-entry], [data-coding-things-switch]");
    if (next && button.nextElementSibling !== next) foot.insertBefore(button, next);
  };
  place();
  const observer = new MutationObserver(place);
  observer.observe(foot, { childList: true });
  return () => observer.disconnect();
}

function UsageButton() {
  const [foot, setFoot] = useState<Element | null>(null);
  useLayoutEffect(() => { setFoot(document.querySelector("[data-coding-rail-foot]")); }, []);
  const sheet = useSheet();
  const { t } = useMessages(messages);
  // Coding keeps the rail mounted even when collapsed or the phone drawer is closed.
  const open = () => sheet.open("usage");
  useCommand(showUsage, open);
  useHeld(Limits, { source: "codex" }, []);
  useHeld(Limits, { source: "antigravity" }, []);
  return <>
    {foot && createPortal(<Tooltip.Root>
      <Tooltip.Trigger render={<IconButton ref={beforeInbox} data-usage-button="" density="compact"
        aria-label={t("usage")} aria-haspopup="dialog" onClick={open} />}>
        <Gauge />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner side="top"><Tooltip.Popup data-coding-tip="">{t("usage")}</Tooltip.Popup></Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>, foot)}
    {sheet.isOpen("usage") && <SheetFrame title={t("usage")} onClose={() => sheet.close()}>
      <div data-usage-panel="" className={styles.panel}><Panel /></div>
    </SheetFrame>}
  </>;
}

function Panel() {
  const { t } = useMessages(messages);
  const [tab, setTab] = useState<"history" | "limits">("history");
  return <>
    <div className={styles.tabs}>
      {(["history", "limits"] as const).map(key => <button key={key} type="button" aria-pressed={tab === key}
        onClick={() => setTab(key)}>{t(key)}</button>)}
    </div>
    {tab === "history" ? <Consumption /> : <Quotas />}
  </>;
}

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usd = (cost: number) => !cost ? "—" : cost < 0.01 ? "<$0.01" : money.format(cost);

const providerNames = new Map([
  ["openai", "OpenAI"], ["openai-codex", "OpenAI Codex"], ["antigravity", "Antigravity"],
]);

const parts = ["input", "output", "cacheRead", "cacheWrite"] as const;
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

function Consumption() {
  const { t } = useMessages(messages);
  const [days, setDays] = useState(1);
  const [group, setGroup] = useState<Group>("model");
  const history = useHeld(History, { days }, ["rows"]);
  const rows = history.kind === "ready" ? history.held.data.rows.rows : [];
  const { totals, items, rate, missing } = summarize(rows, group);
  const total = tokens(totals);
  const names = useTargetNames({
    workspaces: group === "session" ? items.map(i => i.key as WorkspaceId) : [],
    things: group === "provider" ? items.filter(i => i.key.length === 36).map(i => i.key as ThingId) : [],
  });
  function label(key: string) {
    if (group === "session") return names.workspaces.get(key as WorkspaceId)?.name || key.slice(-8);
    if (group === "provider") return names.things.get(key as ThingId)?.name || providerNames.get(key) || key;
    return key;
  }
  return <>
    <div className={styles.row}>
      <div><small>{t("tokens")}</small><strong title={total.toLocaleString()}>{compact.format(total)}</strong></div>
      <div><small>{t("cost")}</small><strong>{usd(totals.cost)}</strong></div>
    </div>
    {total > 0 && <div className={styles.mix} aria-hidden="true">
      {parts.map(key => <span key={key} className={styles[key]} style={{ flex: totals[key] }}
        title={`${t(key)} · ${percent.format(totals[key] / total)}`} />)}
    </div>}
    <div className={styles.legend}>
      {parts.map(key => <div key={key} title={totals[key].toLocaleString()}>
        <i className={styles[key]} aria-hidden="true" /><small>{t(key)}</small>{compact.format(totals[key])}
      </div>)}
    </div>
    <div className={styles.row}>
      <small>{t("rate")}</small>
      {rate !== undefined && <div className={styles.hit} aria-hidden="true">
        <span className={styles.cacheRead} style={{ width: `${rate * 100}%` }} />
      </div>}
      {rate === undefined ? "—" : percent.format(rate)}
    </div>
    <small>{t("scope")}</small>
    {missing && <small>{t("missing")}</small>}
    <div className={`${styles.row} ${styles.filters}`}>
      <select aria-label={t("group")} value={group} onChange={e => setGroup(e.target.value as Group)}>
        {(["model", "provider", "session", "day"] as const).map(key => <option key={key} value={key}>{t(key)}</option>)}
      </select>
      <select aria-label={t("range")} value={days} onChange={e => setDays(Number(e.target.value))}>
        <option value={1}>{t("today")}</option><option value={7}>{t("week")}</option><option value={30}>{t("month")}</option>
      </select>
    </div>
    {!items.length && <small>{t(history.kind === "ready" ? "empty" : history.kind === "loading" ? "loading" : "failed")}</small>}
    <div className={styles.items}>{items.map(item => {
      const share = totals.cost ? item.cost / totals.cost : item.tokens / total;
      const title = t(totals.cost ? "costShare" : "tokenShare", percent.format(share));
      return <div key={item.key} className={styles.item} title={title}>
        <span title={label(item.key)}>{label(item.key)}</span>
        <small title={item.tokens.toLocaleString()}>{compact.format(item.tokens)}</small>
        <span>{usd(item.cost)}</span>
        {items.length > 1 && <div className={styles.share} role="img" aria-label={title}>
          <span style={{ width: `${share * 100}%` }} />
        </div>}
      </div>;
    })}</div>
  </>;
}

function Quotas() {
  const [now, setNow] = useState(Date.now);
  const { t } = useMessages(messages);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return <>
    <Account source="codex" now={now} />
    <Account source="antigravity" now={now} />
    <small>{t("cli")}</small>
  </>;
}

function countdown(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h`;
}

function Account({ source, now }: { source: "codex" | "antigravity"; now: number }) {
  const { t } = useMessages(messages);
  const held = useHeld(Limits, { source }, ["reading"]);
  const limits = held.kind === "ready" ? held.held.plain : undefined;
  const reading = held.kind === "ready" ? held.held.data.reading : null;
  const { overlap, pending, error } = useAction(limits);
  useEffect(() => {
    if (limits) void overlap(ctx => limits.refresh({ force: false }, ctx));
  }, [limits, overlap]);

  const name = source === "codex" ? "Codex CLI" : "Antigravity";
  function color(pool: string, left: number) {
    if (left < 10) return undefined; // Keep the native critical warning.
    if (left < 20) return styles.low;
    if (source === "codex") return styles.codex;
    return pool.startsWith("Claude/GPT") ? styles.claude : styles.gemini;
  }
  function status() {
    if (!reading) return t(error || held.kind === "failed" ? "failed" : "loading");
    if (!reading.windows.length) return t("failed");
    if (error || reading.unavailable) return t("stale");
    return t("checked", new Date(reading.checked).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  }
  return <section className={styles.account}>
    <div className={styles.row}><b>{name}</b>
      <small>{status()}</small>
      <IconButton density="compact" aria-label={`${t("refresh")} · ${name}`} disabled={!limits || pending}
        onClick={() => limits && void overlap(ctx => limits.refresh({ force: true }, ctx))}><RefreshIcon /></IconButton>
    </div>
    {reading?.windows.map(({ name, left, reset }) => <div key={name}>
      <div className={styles.row}>{name}<small>{t("left", left)}</small></div>
      <Meter.Root value={left} aria-label={name} semantic={left < 10 ? "negative" : "neutral"}>
        <Meter.Track className={styles.track}><Meter.Indicator className={color(name, left)} /></Meter.Track>
      </Meter.Root>
      {reset !== null && <small title={new Date(reset).toLocaleString()}>{reset > now ? t("resets", countdown(reset - now)) : t("stale")}</small>}
    </div>)}
  </section>;
}
