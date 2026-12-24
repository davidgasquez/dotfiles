import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import {
  ErrorLine, PickRow, RowList, RowNote, SwitchRow,
  useAction, useHeld, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { type Config, Settings } from "./config.ts";

const levels = THINKING_LEVELS.map(value => ({
  value, label: value === "xhigh" ? "Extra high" : value[0]!.toUpperCase() + value.slice(1),
}));

export function PluginSettings() {
  const settings = useHeld(Settings, {}, ["config"] as const);
  const held = settings.kind === "ready" ? settings.held : undefined;
  const action = useAction(held);
  const [choosing, setChoosing] = useState(false);
  const config = held?.data.config;
  const custom = choosing || !!config?.target;
  const root = useWorkspace(custom ? PI_WORKSPACE : undefined, ["info"] as const);
  const catalog = useSessionModels(root.kind === "ready" ? root.held.data.info.workspace : undefined, "new");
  if (settings.kind === "failed") return <ErrorLine text={settings.error} />;
  if (!held || !config) return null;
  const rows = catalog.kind === "ready" ? catalog.rows.filter(row => row.providerName !== "Antigravity") : undefined;
  const { target, thinking } = config;
  const save = (next: Config) => {
    void action.run(ctx => held.plain.save(next, ctx)).then(result => {
      if (result.kind === "done" && next.target) setChoosing(false);
    });
  };
  return <section data-next-settings="">
    <RowNote>Auto Title names new sessions from your first message. Next Prompt suggests a follow-up after each reply.</RowNote>
    <RowList data={{ "data-next-options": "" }}>
      <SwitchRow label="Use conversation model" checked={!custom} disabled={action.pending}
        data={{ "data-next-follow": "" }}
        onChange={follow => {
          if (!follow) setChoosing(true);
          else if (target) save({ target: null, thinking });
          else setChoosing(false);
        }} />
      {custom ? <ModelPicker variant="rows"
        models={rows}
        value={target ? { ...target, thinking } : null}
        {...(!action.pending && { onChange: ({ provider, model, thinking }) => save({ target: { provider, model }, thinking }) })} /> :
        <PickRow label="Thinking" presentation="dropdown" pending={action.pending}
          data={{ "data-next-thinking": "" }} options={levels} value={thinking}
          onPick={level => save({ target: null, thinking: level })} />}
    </RowList>
    <RowNote>{custom
      ? (target ? "This provider receives your opening message for titles and recent excerpts for suggestions. Both are skipped if unavailable."
        : "Choose a model for titles and suggestions. Until then, both use the conversation model.")
      : "Thinking applies to both tasks, not to the chat itself."}</RowNote>
    <RowNote>If the model requires thinking, Pi uses at least its minimum, even for Off. Antigravity needs a live chat turn and can't be used here.</RowNote>
    <ErrorLine text={action.error ?? (!custom ? undefined :
      root.kind === "failed" ? root.error : root.kind === "unavailable" ? root.why :
      catalog.kind === "failed" ? catalog.error : catalog.kind === "unavailable" ? catalog.why : undefined)} />
  </section>;
}
