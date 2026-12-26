import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
  AddThing, componentOf, Components, ExpandLessIcon, ExpandMoreIcon, Popover, RowSheet,
  SmartToyIcon, useMessages, useNarrowViewport, usePopup, ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, type ModelPickerProps, shownChoice } from "@earendil-works/pi-roam/v1/web/providers";
import { useImperativeHandle, useMemo, useRef, useState } from "react";
import { Logo } from "./logo.tsx";
import { Panel } from "./panel.tsx";
import { messages } from "./plugin.ts";
import styles from "./picker.module.css";

function Picker(props: ModelPickerProps) {
  const { models, value, variant = "field", onChange, mode, addProvidersAt, returnFocus } = props;
  const { t } = useMessages(messages);
  const narrow = useNarrowViewport();
  const popup = usePopup();
  const input = useRef<HTMLInputElement>(null);
  const [sheet, setSheet] = useState(false);
  const [adding, setAdding] = useState(false);
  const afterSheet = useRef<() => void>(undefined);
  const rows = useMemo(() => models?.filter(row => row.models.length).reverse() ?? [], [models]);
  const provider = rows.find(row => row.provider === value?.provider);
  const selected = provider?.models.find(model => model.model === value?.model);
  const editable = !!(models && onChange);
  const open = () => narrow ? setSheet(true) : popup.onOpenChange(true);
  useImperativeHandle(props.ref, () => ({ open: () => { if (editable) open(); } }));

  const choice = models && value ? shownChoice(models, value) : undefined;
  const name = !models ? t("loading") : choice?.name ?? (editable ? t("choose") : t("none"));
  // An unavailable model still has a preference; only a known non-reasoning model hides it.
  const shown = selected?.reasoning === false ? undefined : choice?.thinking;
  const level = shown ? (mode?.active ? mode.label : t(shown)) : null;
  const title = [provider?.name, name, models && value && !selected && t("missing"), level].filter(Boolean).join(" · ");
  const label = <>
    {provider && <Logo name={provider.providerName} size={16} />}
    <span className={styles.name}>{name}</span>
    {level && <span className={styles.level}>{level}</span>}
    {editable && (variant === "ghost" ? <ExpandLessIcon /> : <ExpandMoreIcon />)}
  </>;
  if (!editable) {
    if (variant === "rows") return <ValueRow label={t("model")} value={title} />;
    if (models && !rows.length && !value && variant === "ghost") return null;
    return <span data-providers-picker="read" className={styles.trigger} title={title}>{label}</span>;
  }

  const button = <button type="button" className={styles.trigger} data-variant={variant} data-providers-picker="pick"
    data-providers-model-trigger="" aria-label={t("model") + ": " + title} title={title}
    onClick={narrow ? open : undefined} aria-haspopup="dialog">{label}</button>;
  const panel = (close: () => void) => <Panel input={input} rows={rows} name={name}
    offered={selected?.thinkingLevels ?? THINKING_LEVELS} shown={shown}
    value={value} onChange={onChange} onNone={props.onNone} mode={mode}
    add={addProvidersAt ? () => setAdding(true) : undefined}
    close={after => {
      // A phone sheet owns a history entry. Finish dismissing it before opening
      // the provider sheet or a mode's cost confirmation.
      if (sheet) afterSheet.current = after;
      close();
      if (!sheet) after?.();
    }} />;
  const control = narrow || sheet ? button : <Popover.Root popup={popup}>
    <Popover.Trigger render={button} />
    <Popover.Portal>
      <Popover.Positioner side={variant === "ghost" ? "top" : "bottom"} align="center" sideOffset={6}>
        <Popover.Popup aria-label={t("choose")} className={styles.popup}
          initialFocus={() => matchMedia("(pointer: coarse)").matches ? false : input.current ?? true}
          finalFocus={() => {
            if (!returnFocus) return true;
            if (document.activeElement === document.body || document.activeElement?.closest("[data-model-panel]")) returnFocus();
            return false;
          }}>
          {panel(() => popup.onOpenChange(false))}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
  return <>
    {variant === "rows" ? <ValueRow label={t("model")} control={control} /> : control}
    {sheet && <RowSheet Icon={SmartToyIcon} title={t("choose")} line={null} onClose={() => {
      setSheet(false);
      afterSheet.current?.();
      afterSheet.current = undefined;
    }}>{({ close }) => panel(close)}</RowSheet>}
    {adding && addProvidersAt && <AddThing workspace={addProvidersAt} kind={ModelProvider}
      onClose={() => setAdding(false)} onAdded={() => setAdding(false)} />}
  </>;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(Components, [componentOf(ModelPicker, Picker, { replaces: true })]);
});
