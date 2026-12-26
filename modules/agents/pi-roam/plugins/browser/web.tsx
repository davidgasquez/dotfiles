import { defineFacet, PI_WORKSPACE, Translations } from "@earendil-works/pi-roam/v1";
import { ActionRow, CheckRow, ErrorLine, InputRow, PublicIcon, RowHeading, RowList, RowNote, type ThingSettingsProps, useAction, useHeld, useMe, useMessages, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { useState } from "react";
import { Pairing, pairingProblem, tokenFrom } from "./pairing.ts";
import { browser, ChromeTools, tools } from "./plugin.ts";

const messages = browser.messages({ en: {
  title: "Chrome",
  note: "The main agent can use your signed-in Chrome on this device. Drag a tab into the Pi group to share it, or out to take it back. Disconnect in the Playwright Extension to stop control.",
  hidden: "Disabled here: agents here and below get no Chrome tools.",
  connect: "Connect and list shared tabs", inspect: "Read page content and controls",
  act: "Navigate, click and fill forms", screenshot: "Capture the visible page", disconnect: "Close Pi tabs and disconnect",
  manage: "Manage automatic connections in Pi’s Chrome settings.",
  workspaceFailed: "Couldn’t load the Global workspace for Chrome pairing. Reload the page to try again.",
  pairingFailed: "Couldn’t load Chrome’s pairing status. Reload the page to try again.",
  unavailable: "Chrome pairing settings are unavailable.",
  automatic: "Automatic connection",
  paired: "On · Token encrypted in Pi’s vault. Changing it disconnects Pi from Chrome.",
  unpaired: "Not paired · Pi won’t open Chrome. Paste the token line from Playwright Extension → Manage clients.",
  token: "Extension token",
  replacement: "Paste replacement",
  paste: "Paste token",
  replace: "Replace token",
  save: "Save token",
  remove: "Remove token",
  invalid: "Paste the token or the full PLAYWRIGHT_MCP_EXTENSION_TOKEN= line.",
  applies: "Applies everywhere Chrome tools are enabled. Keep Chrome running. Pi closes its temporary tabs on disconnect. Drag a tab out of the group to keep it.",
} });

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  switchesPage(self, ChromeTools, {
    more: PairingSettings, makeRow: CheckRow, title: messages.message("title"), icon: PublicIcon, switches: tools,
    note: messages.message("note"), hiddenLine: messages.message("hidden"),
    labels: {
      connect: { label: messages.message("connect") }, inspect: { label: messages.message("inspect") },
      act: { label: messages.message("act") }, screenshot: { label: messages.message("screenshot") },
      disconnect: { label: messages.message("disconnect") },
    },
  });
});

function PairingSettings(props: ThingSettingsProps) {
  const me = useMe();
  return me?.kind === "person" && me.owner ? <OwnerSettings {...props} /> : null;
}

function OwnerSettings({ workspace, readOnly }: ThingSettingsProps) {
  const { t } = useMessages(messages);
  const root = useWorkspace(PI_WORKSPACE, ["info"] as const);
  if (root.kind !== "ready") {
    const problem = pairingProblem("workspace", root);
    return problem ? <ErrorLine text={t(problem)} /> : null;
  }
  if (readOnly || workspace !== root.held.data.info.workspace) {
    return <RowNote>{t("manage")}</RowNote>;
  }
  return <PairingForm />;
}

function PairingForm() {
  const { t } = useMessages(messages);
  const status = useHeld(Pairing, {}, ["paired"] as const);
  const action = useAction(status.kind === "ready" ? status.held : undefined);
  const [draft, setDraft] = useState("");
  if (status.kind !== "ready") {
    const problem = pairingProblem("pairing", status);
    return problem ? <ErrorLine text={t(problem)} /> : null;
  }
  const { held } = status;
  const { paired } = held.data;
  const token = tokenFrom(draft);
  const save = () => {
    if (!token || action.pending) return;
    const value = new TextEncoder().encode(token);
    setDraft("");
    void action.run(ctx => held.plain.save({ value }, ctx)).finally(() => value.fill(0));
  };
  const remove = () => {
    setDraft("");
    void action.run(ctx => held.plain.remove({}, ctx));
  };
  return <>
    <RowHeading>{t("automatic")}</RowHeading>
    <RowNote>{paired ? t("paired") : t("unpaired")}</RowNote>
    <RowList>
      <InputRow secret label={t("token")} placeholder={paired ? t("replacement") : t("paste")}
        data={{ "data-chrome-token": "" }} value={draft} onChange={setDraft} onSubmit={save} />
      <ActionRow label={paired ? t("replace") : t("save")} data={{ "data-chrome-save": "" }}
        disabled={!token || action.pending} onChoose={save} />
      {paired && <ActionRow danger label={t("remove")} data={{ "data-chrome-remove": "" }}
        disabled={action.pending} onChoose={remove} />}
    </RowList>
    <ErrorLine text={draft && !token ? t("invalid") : action.error} />
    <RowNote>{t("applies")}</RowNote>
  </>;
}
