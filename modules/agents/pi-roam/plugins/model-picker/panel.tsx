import { Tooltip } from "@earendil-works/elanor-react";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ModelInfo, ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { AddIcon, CheckIcon, SearchIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ModelPickerProps } from "@earendil-works/pi-roam/v1/web/providers";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Logo } from "./logo.tsx";
import { messages } from "./plugin.ts";
import styles from "./picker.module.css";

type PanelProps = Pick<ModelPickerProps, "value" | "mode" | "onChange" | "onNone"> & {
  input: RefObject<HTMLInputElement | null>;
  rows: ProviderRows[];
  name: string;
  offered: readonly ModelChoice["thinking"][];
  shown: ModelChoice["thinking"] | undefined;
  close: (after?: () => void) => void;
  add?: () => void;
};

const fold = (text: string) => text.toLowerCase().replace(/[-_/]+/g, " ").trim();

function results(rows: ProviderRows[], current: ProviderRows | undefined, query: string) {
  const words = query.split(/\s+/);
  const hits = [];
  for (const row of rows) {
    if (!query && row !== current) continue;
    const provider = fold(row.name + " " + row.providerName);
    // The Codex catalog is ordered oldest first. Put current versions in reach.
    const models = row.providerName === "OpenAI Codex" ? row.models.toReversed() : row.models;
    for (const model of models) {
      const name = fold(model.name);
      const id = fold(model.model);
      if (query && !words.every(w => name.includes(w) || id.includes(w) || provider.includes(w))) continue;
      const rank = name === query || id === query ? 0 : name.startsWith(query) || id.startsWith(query) ? 1 : 2;
      hits.push({ row, model, rank });
    }
  }
  return hits.sort((a, b) => a.rank - b.rank);
}

function Brand({ provider, model }: { provider: string; model: string }) {
  // A gateway can serve several families. The rail always shows the account.
  const name = /^Claude\b/i.test(model) ? "Claude" : /^Gemini\b/i.test(model) ? "Google" : provider;
  return <Logo name={name} size={16} />;
}

export function Panel({ input, rows, value, name, offered, shown, mode, onChange, onNone, close, add }: PanelProps) {
  const { t } = useMessages(messages);
  const [browse, setBrowse] = useState(value?.provider);
  const [search, setSearch] = useState("");
  const models = useRef<HTMLDivElement>(null);
  const levels = useRef<HTMLDivElement>(null);
  const provider = rows.find(row => row.provider === browse) ?? rows[0];
  const query = fold(search);
  const hits = useMemo(() => results(rows, provider, query), [rows, provider, query]);

  useLayoutEffect(() => {
    const list = models.current!;
    list.scrollTop = 0;
    if (!query && !onNone) list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }, [provider?.provider, query, !!onNone]);

  function pick(row: ProviderRows, model: ModelInfo, keyboard: boolean) {
    if (row.provider !== value?.provider || model.model !== value.model) {
      onChange?.({ provider: row.provider, model: model.model, thinking: value?.thinking ?? "medium" });
    }
    if (!model.reasoning) return close();
    setBrowse(row.provider);
    setSearch("");
    if (keyboard) requestAnimationFrame(() => levels.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus());
  }

  function think(thinking: ModelChoice["thinking"]) {
    if (!value) return;
    const commit = () => {
      if (shown !== thinking) onChange?.({ ...value, thinking });
    };
    if (mode?.active) mode.leave(commit);
    else commit();
    close();
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const { isComposing, keyCode } = event.nativeEvent;
    if (event.defaultPrevented || isComposing || keyCode === 229) return;
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const { key, target } = event;
    if (!(target instanceof HTMLElement)) return;
    const typing = target === input.current;
    const column = target.closest<HTMLElement>("[data-column]");
    let next: HTMLElement | null | undefined;
    if (typing && key === "Enter") {
      event.preventDefault();
      const first = hits[0];
      if (first) pick(first.row, first.model, true);
      return;
    }
    if (!column || !key.startsWith("Arrow")) return;
    if (key === "ArrowDown" || key === "ArrowUp") {
      const buttons = Array.from(column.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      const index = buttons.findIndex(button => button === target);
      next = key === "ArrowDown" ? buttons[index + 1] :
        buttons[index - 1] ?? (!typing && column.dataset.column === "models" ? input.current : buttons.at(-1));
    }
    if (key === "ArrowLeft" && (!typing || !search)) {
      next = column === levels.current ? input.current : event.currentTarget.querySelector('[data-column="providers"] [aria-pressed="true"]');
    }
    if (key === "ArrowRight" && column !== levels.current && (!typing || input.current?.selectionStart === search.length)) {
      next = column.dataset.column === "providers" ? input.current :
        levels.current?.querySelector('[aria-pressed="true"]');
    }
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }

  return <div className={styles.panel} data-model-panel="" onKeyDown={navigate}>
    <div className={styles.rail} data-column="providers" role="group" aria-label={t("providers")}>
      {rows.map(row => <Tooltip.Root key={row.provider}>
        <Tooltip.Trigger render={<button type="button" aria-label={row.name} aria-pressed={!query && provider === row}
          onClick={() => { setBrowse(row.provider); setSearch(""); }} />}>
          <Logo name={row.providerName} size={21} />
        </Tooltip.Trigger>
        <Tooltip.Portal><Tooltip.Positioner side="right"><Tooltip.Popup>{row.name}</Tooltip.Popup></Tooltip.Positioner></Tooltip.Portal>
      </Tooltip.Root>)}
      {add && <button data-providers-add-provider="" className={styles.add} type="button" title={t("add")} aria-label={t("add")} onClick={() => close(add)}><AddIcon /></button>}
    </div>
    <div className={styles.middle} data-column="models">
      <label className={styles.search}>
        <SearchIcon />
        <input ref={input} data-providers-search="" type="search" autoComplete="off" spellCheck={false} aria-label={t("search")}
          placeholder={t("search")} value={search} onChange={event => setSearch(event.currentTarget.value)} />
      </label>
      <div className={styles.caption}>{query ? t("results") : provider?.name}</div>
      <div ref={models} className={styles.list} role="group" aria-label={t("model")}>
        {onNone && !query && <button type="button" data-providers-no-model="" aria-pressed={!value} onClick={() => { onNone(); close(); }}>
          <span>{t("none")}</span>{!value && <CheckIcon />}
        </button>}
        {hits.map(({ row, model }) => {
          const chosen = value?.provider === row.provider && model.model === value.model;
          return <button type="button" key={row.provider + "/" + model.model} aria-pressed={chosen}
            data-providers-model={model.model} title={model.name + " · " + row.name + " · " + model.model}
            onClick={event => pick(row, model, event.detail === 0)}>
            <Brand provider={row.providerName} model={model.name} />
            <span>{model.name}{query && <small>{row.name}</small>}</span>
            {chosen && <CheckIcon />}
          </button>;
        })}
        {!hits.length && <div className={styles.caption}>{query ? t("noMatch") : t("empty")}</div>}
      </div>
    </div>
    {shown && <div className={styles.levels} data-column="levels" ref={levels}
      role="group" aria-label={t("thinking")}>
      <div className={styles.heading}>{t("thinking")}<small title={name}>{name}</small></div>
      {offered.map(level => {
        const active = !mode?.active && shown === level;
        return <button type="button" key={level} data-providers-level={level} aria-pressed={active}
          disabled={mode?.active && mode.disabled} onClick={() => think(level)}>
          <span>{t(level)}</span>{active && <CheckIcon />}
        </button>;
      })}
      {mode && <button type="button" aria-pressed={mode.active} data-providers-level={mode.label}
        disabled={mode.disabled} onClick={() => close(mode.active ? undefined : mode.enable)}>
        <span>{mode.label}</span>{mode.active && <CheckIcon />}
      </button>}
    </div>}
  </div>;
}
