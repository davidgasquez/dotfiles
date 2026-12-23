import { Composer, Dropdown } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, type ModelChoice, THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
  Components, componentOf, ConfirmSheet, ErrorLine, useAction, useHeld, usePopup, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { ComposerFooterView, type ComposerFooterViewProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { cloneElement, isValidElement, type ReactElement, useMemo, useState } from "react";
import { ASTRA, Mode } from "./plugin.ts";
import "./styles.css";

// Pi Roam 1.10–1.11 provide the session and model through FooterPicker and the conversation
// through SessionLocation. Leave the entire built-in footer alone if that shape changes.
type Picker = {
  session: SessionId;
  models: readonly ProviderRows[];
  value: ModelChoice;
  onChange?: (choice: ModelChoice) => void;
};

function Footer(props: ComposerFooterViewProps) {
  const { BuiltIn, pickers, location } = props;
  if (!isValidElement<Picker>(pickers) || !isValidElement<{ session: SessionId; conversation: ConversationKey }>(location) ||
      !location.props.conversation || !pickers.props.session || location.props.session !== pickers.props.session ||
      pickers.props.value?.model !== ASTRA || !Array.isArray(pickers.props.models)) return <BuiltIn {...props} />;
  const { session, conversation } = location.props;
  return <BuiltIn {...props} pickers={<AstraPicker key={`${session}:${conversation}:${pickers.props.value.provider}`}
    picker={pickers} conversation={conversation} />} />;
}

const levels = [...THINKING_LEVELS, "persistent"] as const;
type Level = typeof levels[number];

function AstraPicker({ picker, conversation }: { picker: ReactElement<Picker>; conversation: ConversationKey }) {
  const { session, models, value, onChange } = picker.props;
  const mode = useHeld(Mode, { session }, ["choice"] as const);
  const held = mode.kind === "ready" ? mode.held : undefined;
  const current = held?.data.choice;
  const action = useAction(held);
  const activity = useWorkspace(session, ["activity"] as const);
  const busy = activity.kind !== "ready" || activity.held.data.activity.attention === "working";
  const popup = usePopup();
  const composer = Composer.useActions();
  const [confirm, ask] = useState(false);
  // Ask the built-in picker for just its model trigger. This is a presentation-only copy;
  // the original catalog, the model picker handle and Pi's normal choice setter stay intact.
  const modelOnly = useMemo(() => {
    const row = models.find(row => row.provider === value.provider);
    const selected = row?.models.find(model => model.model === ASTRA);
    if (!selected?.reasoning) return;
    return models.map(item => item !== row ? item : {
      ...row, models: row.models.map(model => model === selected ? { ...model, reasoning: false } : model),
    });
  }, [models, value.provider]);
  if (!current || current.conversation !== conversation || current.provider !== value.provider || !modelOnly) return picker;
  const configure = held.can.configure;
  const { enabled, provider } = current;
  const target = { conversation, provider };
  const level: Level = enabled ? "persistent" : value.thinking;
  const modelPicker = cloneElement(picker, { models: modelOnly });
  if (!configure || !onChange) return enabled ? <>{modelPicker}<span data-providers-picker="read">persistent</span></> : picker;

  async function pick(next: Level | null) {
    if (!next || next === level || !configure || !onChange) return;
    if (next === "persistent") { ask(true); return; }
    if (enabled) {
      const result = await action.overlap(ctx => configure.set({ target, enabled: false }, ctx));
      if (result.kind !== "done") return;
    }
    // Persistent is a provider mode, never a value in Pi's fixed ThinkingLevel schema.
    if (next !== value.thinking) onChange({ ...value, thinking: next });
  }

  return <>{modelPicker}
    <Dropdown.Root<Level> value={level} open={popup.open} onValueChange={next => void pick(next)}
      disabled={action.pending || (busy && enabled)}
      onOpenChange={(open, details) => {
        popup.onOpenChange(open);
        if (!open && !matchMedia("(pointer: coarse)").matches &&
            ["item-press", "escape-key", "trigger-press"].includes(details.reason)) {
          queueMicrotask(() => composer.focus({ at: "caret" }));
        }
      }}>
      <Dropdown.Trigger variant="ghost" density="compact" aria-label="Thinking level"
        data-providers-picker="pick" data-providers-thinking="" data-openai-thinking="">
        <Dropdown.Value>{(selected: Level) => selected}</Dropdown.Value>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Positioner>
          <Dropdown.Popup data-providers-levels="">
            <Dropdown.List>
              {levels.map(item => <Dropdown.Item key={item} value={item} data-providers-level={item}
                disabled={item === "persistent" && busy}
                title={item === "persistent" ? (busy ? "Available between turns" : "Up to 24 hours per turn") : undefined}>
                <Dropdown.ItemText>{item}</Dropdown.ItemText>
                <Dropdown.ItemIndicator data-providers-check="" />
              </Dropdown.Item>)}
            </Dropdown.List>
          </Dropdown.Popup>
        </Dropdown.Positioner>
      </Dropdown.Portal>
    </Dropdown.Root>
    {confirm && !busy && !enabled && <ConfirmSheet title="Enable persistent reasoning?"
      text="GPT-6.3 Astra can work for up to 24 hours per turn, which can substantially increase cost or plan usage. Choose a fixed thinking level to switch back. Subagents keep their own levels."
      act="Enable persistent" danger={false} onClose={() => ask(false)}
      onConfirm={ctx => configure.set({ target, enabled: true }, ctx)} />}
    <ErrorLine text={action.error} />
  </>;
}

export default defineFacet((_host, self) => {
  self.contribute(Components, [componentOf(ComposerFooterView, Footer, { replaces: true })]);
});
