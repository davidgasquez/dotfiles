import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine, RowList, requestForm, TerminalIcon, type ThingSettingsProps, thingPage, useAction, useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { ModelsRefreshedRow, ModelsRow } from "@earendil-works/pi-roam/v1/web/providers";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { AntigravityModels, Approval, messages, Steps } from "./plugin.ts";

const read = ["cli", "info", "models", "modelsRefreshedAt"] as const;

function Settings({ held, readOnly }: ThingSettingsProps<typeof AntigravityModels, typeof read>) {
  const { t } = useMessages(messages);
  const { cli, info, models, modelsRefreshedAt } = held.data;
  const refresh = readOnly ? undefined : held.can.manage?.refreshModels;
  const action = useAction(held.can.manage);
  return <>
    <p>{t(cli === "ready" ? "notice" : cli)}</p>
    <RowList>
      <ModelsRow models={models.rows} providerName={info.providerName} />
      <ModelsRefreshedRow refreshedAt={modelsRefreshedAt} refresh={refresh && {
        pending: action.pending,
        run: () => void action.run(ctx => refresh({}, ctx)),
      }} />
    </RowList>
    <ErrorLine text={action.error} />
  </>;
}

export default defineFacet((_host, self) => {
  requestForm(self, Approval);
  entryRenderer(self, Steps, ({ entry: { data } }) => <details>
    <summary>Antigravity · {data.length} {data.length === 1 ? "step" : "steps"}</summary>
    {data.map(({ title, status, changes }, index) => <div key={index}>
      <strong>{title}</strong> · {status}
      {changes && <pre style={{ overflow: "auto", maxHeight: 320 }}>{changes}</pre>}
    </div>)}
  </details>);
  self.contribute(Translations, messages.translations);
  thingPage(self, AntigravityModels, {
    title: messages.message("title"), icon: TerminalIcon, views: [], configuration: true,
    settings: { component: Settings, read },
    status: { read: ["cli"], component: ({ held }) => {
      const { cli } = held.data;
      const { t } = useMessages(messages);
      return <span>{t(cli === "blocked" ? "blockedStatus" : cli === "ready" || cli === "checking" ? cli : "unavailableStatus")}</span>;
    } },
  });
});
