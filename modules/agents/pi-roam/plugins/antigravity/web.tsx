import { defineFacet, Translations, type SessionId } from "@earendil-works/pi-roam/v1";
import {
  ConfirmSheet, useHeld, useWatch, ErrorLine, RowList, TerminalIcon, type ThingSettingsProps, thingPage, useAction, useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { ModelsRefreshedRow, ModelsRow } from "@earendil-works/pi-roam/v1/web/providers";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { agyPlugin, Approval, AntigravityModels, messages } from "./plugin.ts";

const read = ["cli", "info", "models", "modelsRefreshedAt"] as const;

function Settings({ held, readOnly }: ThingSettingsProps<typeof AntigravityModels, typeof read>) {
  const { t } = useMessages(messages);
  const { cli, info, models, modelsRefreshedAt } = held.data;
  const refresh = readOnly ? undefined : held.can.manage?.refreshModels;
  const action = useAction(held.can.manage);
  return <>
    <p>{t(cli)}</p>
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
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "controls", part: agyPlugin.id("permission"), component: ({ where }) =>
    where.session ? <Permission session={where.session} /> : null });
  thingPage(self, AntigravityModels, {
    title: messages.message("title"), icon: TerminalIcon, views: [], configuration: true,
    settings: { component: Settings, read },
    status: { read: ["cli"], component: ({ held }) => <span>{useMessages(messages).t(held.data.cli)}</span> },
  });
});

function Permission({ session }: { session: SessionId }) {
  const held = useHeld(Approval, { session }, [] as const);
  const can = held.kind === "ready" ? held.held.can.configure : undefined;
  const question = useWatch(can?.question);
  const action = useAction(can);
  if (!question || !can) return null;
  const { id, title, detail } = question;
  return <ConfirmSheet key={id} title="Antigravity requests permission" text={title} act="Allow once"
    onClose={() => void action.run(ctx => can.answer({ id, allow: false }, ctx))}
    onConfirm={ctx => can.answer({ id, allow: true }, ctx)}>
    <pre style={{ maxHeight: '40dvh', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail}</pre>
  </ConfirmSheet>;
}
