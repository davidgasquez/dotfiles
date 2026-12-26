import { Button, CopyButton, Stack } from "@earendil-works/elanor-react";
import { defineFacet, PublicBase } from "@earendil-works/pi-roam/v1";
import {
  ConfirmPopover,
  ErrorLine,
  PiSettings,
  RowList,
  RowNote,
  SheetFrame,
  SmartToyIcon,
  useAction,
  useHeld,
  useMe,
  useSheet,
  ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { Access } from "./access.ts";
import { delegates, MCP_PATH } from "./plugin.ts";

function Settings() {
  const me = useMe();
  const sheet = useSheet();
  if (me?.kind !== "person" || !me.owner) return null;
  return (
    <>
      <ValueRow
        data={{ "data-delegates": "" }}
        Icon={SmartToyIcon}
        label="Delegates"
        value="Grok Bot, ChatGPT"
        onChoose={() => sheet.open("connections")}
      />
      {sheet.isOpen("connections") && (
        <SheetFrame title="Delegates" onClose={sheet.close}>
          <Connections />
        </SheetFrame>
      )}
    </>
  );
}

function Connections() {
  const access = useHeld(Access, {}, ["connections"] as const);
  const base = useHeld(PublicBase, {}, ["host"] as const);
  const action = useAction(access.kind === "ready" ? access.held : undefined);
  const [offer, setOffer] = useState<{ name: string; secret: string }>();
  if (access.kind === "failed") return <ErrorLine text={access.error} />;
  if (access.kind !== "ready" || base.kind !== "ready") return null;
  const { held } = access;
  const address = new URL(MCP_PATH, base.held.data.host ?? location.origin);
  const { grok, chatgpt } = held.data.connections;
  return (
    <Stack gap="medium">
      <RowNote>
        Only connect clients you trust. They can start agents in any project, read delegated replies and stop delegated
        sessions. Agents can run commands and access your files.
      </RowNote>
      <RowList>
        <ValueRow
          label="MCP server"
          description={<code>{address.href}</code>}
          control={<CopyButton aria-label="Copy MCP address" copiedLabel="Copied" value={address.href} />}
        />
      </RowList>
      {address.protocol !== "https:" && (
        <RowNote>For remote access, configure a private HTTPS address in Public address first.</RowNote>
      )}
      {(["Grok Bot", "ChatGPT"] as const).map(name => {
        const token = name === "Grok Bot";
        const active = token ? grok : chatgpt;
        const pending = offer?.name === name;
        return (
          <RowList key={name}>
            <ValueRow
              label={name}
              description={
                active ? (token ? "Token issued" : "Connected") : pending ? "Waiting for sign-in" : "Not connected"
              }
              control={
                active || pending ? (
                  <ConfirmPopover
                    act="Revoke"
                    title={`Revoke ${name} access?`}
                    text="New requests will be refused. Work already started will continue."
                    onConfirm={async ctx => {
                      await held.plain.disconnect({ name }, ctx);
                      if (pending) setOffer(undefined);
                    }}
                    trigger={<Button hierarchy="tertiary">Revoke</Button>}
                  />
                ) : (
                  <Button
                    data-pair={name}
                    hierarchy="secondary"
                    pending={action.pending}
                    disabled={!!offer}
                    onClick={() =>
                      action.run(async ctx => setOffer({ name, secret: await held.plain.connect({ name }, ctx) }))
                    }
                  >
                    {token ? "Create token" : "Get code"}
                  </Button>
                )
              }
            />
            {pending && (token || !active) && (
              <ValueRow
                label={token ? "Authorization header" : "Pairing code"}
                description={
                  token ? (
                    "Paste the copied value into Grok Bot's Authorization header. You can only copy it here."
                  ) : (
                    <>
                      Use OAuth in ChatGPT and enter <code>{offer.secret}</code> on Pi's sign-in page within 10 minutes.
                    </>
                  )
                }
                control={
                  <CopyButton
                    aria-label="Copy credential"
                    copiedLabel="Copied"
                    value={token ? `Bearer ${offer.secret}` : offer.secret}
                  />
                }
              />
            )}
          </RowList>
        );
      })}
      <ErrorLine text={action.error} />
      {offer && (
        <Button hierarchy="secondary" onClick={() => setOffer(undefined)}>
          Done
        </Button>
      )}
    </Stack>
  );
}

export default defineFacet((_host, self) => {
  self.contribute(PiSettings, [{ slot: "this-pi", part: delegates.id("connections"), order: 12, component: Settings }]);
});
