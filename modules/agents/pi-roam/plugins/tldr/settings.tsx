import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import {
  createPortal, ErrorLine, PickRow, RowHeading, RowList, RowNote, SwitchRow,
  useAction, useHeld, usePageView, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useLayoutEffect, useState } from "react";
import { type Config, LUNA, Settings } from "./config.ts";

const levels = THINKING_LEVELS.map(value => ({
  value, label: value === "xhigh" ? "Extra high" : value[0]!.toUpperCase() + value.slice(1),
}));

function Controls() {
  const settings = useHeld(Settings, {}, ["config"] as const);
  const held = settings.kind === "ready" ? settings.held : undefined;
  const action = useAction(held);
  const config = held?.data.config;
  const root = useWorkspace(config?.target ? PI_WORKSPACE : undefined, ["info"] as const);
  const catalog = useSessionModels(root.kind === "ready" ? root.held.data.info.workspace : undefined, "new");
  if (settings.kind === "failed") return <ErrorLine text={settings.error} />;
  if (!held || !config) return null;
  const { target, thinking, automatic } = config;
  const rows = catalog.kind === "ready" ? catalog.rows : undefined;
  const accounts = rows?.filter(row => row.providerName === "OpenAI" && row.models.some(item => item.model === LUNA));
  const selected = target !== "luna" ? target : accounts?.length === 1 ? { provider: accounts[0]!.provider, model: LUNA } : null;
  const save = (patch: Partial<Config>) => void action.run(ctx => held.plain.save({ ...config, ...patch }, ctx));
  return <>
    <RowHeading>Thread recaps</RowHeading>
    <RowList data={{ "data-tldr-options": "" }}>
      <SwitchRow label="Summarize after each reply" checked={automatic} disabled={action.pending}
        data={{ "data-tldr-automatic": "" }} onChange={automatic => save({ automatic })} />
      <SwitchRow label="Use conversation model" checked={!target} disabled={action.pending}
        data={{ "data-tldr-follow": "" }} onChange={follow => save({ target: follow ? null : "luna" })} />
      {target ? <ModelPicker variant="rows" models={rows} value={selected ? { ...selected, thinking } : null}
        onChange={choice => save({
          target: { provider: choice.provider, model: choice.model },
          thinking: selected ? choice.thinking : thinking,
        })} /> :
        <PickRow label="Thinking" presentation="dropdown" pending={action.pending}
          data={{ "data-tldr-thinking": "" }} options={levels} value={thinking}
          onPick={thinking => save({ thinking })} />}
    </RowList>
    {target === "luna" && rows && !selected &&
      <RowNote>Choose an account for GPT-6 Luna or pick another model.</RowNote>}
    <RowNote>{automatic ? "Pi sends thread excerpts to the selected model after each reply." :
      "Pi sends thread excerpts to the selected model only when you click the refresh icon."} Each new recap can cost tokens. Your chat settings stay the same.</RowNote>
    <ErrorLine text={action.error ?? (!target ? undefined : catalog.kind === "failed" ? catalog.error :
      catalog.kind === "unavailable" ? catalog.why : undefined)} />
  </>;
}

// Pi 1.11 has no plugin-detail contribution slot. Gate the portal on the exact
// native route; only wait for the facts list on that page, never in the editor.
function PluginDetail() {
  const [node, setNode] = useState<HTMLElement>();
  useLayoutEffect(() => {
    const section = document.createElement("section");
    section.dataset.tldrSettings = "";
    const observer = new MutationObserver(place);
    function place() {
      const facts = document.querySelector("[data-chrome-plugin-view] > [data-chrome-plugin-facts]");
      if (!facts) return;
      observer.disconnect();
      facts.before(section);
      setNode(section);
    }
    observer.observe(document.body, { childList: true, subtree: true });
    place();
    return () => { observer.disconnect(); section.remove(); };
  }, []);
  return node ? createPortal(<Controls />, node) : null;
}

export function PluginSettings() {
  const page = useDrawnPage(usePageView());
  return page.kind === "app" && page.app.id === "pi.chrome.plugins" &&
    page.piece.length === 2 && page.piece[0] === "plugin" && page.piece[1] === "david.tldr"
    ? <PluginDetail /> : null;
}
