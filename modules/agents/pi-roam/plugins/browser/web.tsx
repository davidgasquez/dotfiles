import { defineFacet, PI_WORKSPACE, Translations } from "@earendil-works/pi-roam/v1";
import { ActionRow, CheckRow, ErrorLine, InputRow, PublicIcon, RowHeading, RowList, RowNote, type ThingSettingsProps, useAction, useHeld, useMe, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { useState } from "react";
import { Pairing, tokenFrom } from "./pairing.ts";
import { browser, ChromeTools, tools } from "./plugin.ts";

const messages = browser.messages({ en: {
  title: "Chrome",
  note: "The main agent can use your signed-in Chrome on this device. Drag a tab into the Pi group to share it, or out to take it back. Disconnect in the Playwright Extension to stop control.",
  hidden: "Disabled here: agents here and below get no Chrome tools.",
  connect: "Connect and list shared tabs", inspect: "Read page content and controls",
  act: "Navigate, click and fill forms", screenshot: "Capture the visible page", disconnect: "Close Pi tabs and disconnect",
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

function PairingSettings({ workspace, readOnly }: ThingSettingsProps) {
  const me = useMe();
  const root = useWorkspace(PI_WORKSPACE, ["info"] as const);
  if (me?.kind !== "person" || !me.owner) return null;
  if (root.kind !== "ready") return null;
  if (readOnly || workspace !== root.held.data.info.workspace) {
    return <RowNote>Manage automatic connections in Pi’s Chrome settings.</RowNote>;
  }
  return <PairingForm />;
}

function PairingForm() {
  const status = useHeld(Pairing, {}, ["paired"] as const);
  const held = status.kind === "ready" ? status.held : undefined;
  const action = useAction(held);
  const [draft, setDraft] = useState("");
  if (status.kind === "failed") return <ErrorLine text={status.error} />;
  if (!held) return null;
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
    <RowHeading>Automatic connection</RowHeading>
    <RowNote>{paired ? "On · Token encrypted in Pi’s vault. Changing it disconnects Pi from Chrome." :
      "Not paired · Pi won’t open Chrome. Paste the token line from Playwright Extension → Manage clients."}</RowNote>
    <RowList>
      <InputRow secret label="Extension token" placeholder={paired ? "Paste replacement" : "Paste token"}
        data={{ "data-chrome-token": "" }} value={draft} onChange={setDraft} onSubmit={save} />
      <ActionRow label={paired ? "Replace token" : "Save token"} data={{ "data-chrome-save": "" }}
        disabled={!token || action.pending} onChoose={save} />
      {paired && <ActionRow danger label="Remove token" data={{ "data-chrome-remove": "" }}
        disabled={action.pending} onChoose={remove} />}
    </RowList>
    <ErrorLine text={draft && !token ? "Paste the token or the full PLAYWRIGHT_MCP_EXTENSION_TOKEN= line." : action.error} />
    <RowNote>Applies everywhere Chrome tools are enabled. Keep Chrome running. Pi closes its temporary tabs on disconnect. Drag a tab out of the group to keep it.</RowNote>
  </>;
}
