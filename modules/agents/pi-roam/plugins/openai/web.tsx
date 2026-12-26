import { type Context, defineFacet, type SessionId, sessionOf, Translations, until, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import {
  AutoAwesomeIcon, type Command, command, Components, componentOf, ConfirmSheet, ErrorLine,
  namedContext, useAction, useCommand, useHeld, useHost, useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { ThinkingMode, ThinkingScope } from "@earendil-works/pi-roam/v1/web/providers";
import { useEffect, useState } from "react";
import { ASTRA, messages, Mode, openai } from "./plugin.ts";

// Share the picker's eligibility check with Voice, including on New.
const CodexAstra = namedContext<boolean>(openai.id("codex-astra"), false);

const enable: Command = {
  id: openai.id("persistent"), title: messages.message("enable"), icon: AutoAwesomeIcon,
  searchTerms: [messages.message("search")],
};
const disable: Command = {
  id: openai.id("disable-persistent"), title: messages.message("disable"), icon: AutoAwesomeIcon,
  searchTerms: [messages.message("search")],
};

// One scope per composer. Pi renders the level and its checkmark in both the
// native picker and the command menu; fixed efforts stay ordinary ModelChoices.
function AstraMode({ workspace, conversation, models, value, busy, children }: ThinkingScope) {
  const host = useHost();
  const { t } = useMessages(messages);
  const row = value?.model === ASTRA ? models?.find(row => row.provider === value.provider) : undefined;
  // The provider's catalog name, not the user-editable account label. The
  // worker checks the actual provider type before it accepts a choice.
  const isCodexAstra = row?.providerName === "OpenAI Codex" && row.models.some(m => m.model === ASTRA && m.reasoning);
  const session = conversation && isCodexAstra ? sessionOf(workspace) : undefined;
  const hold = useHeld(Mode, session ? { session } : undefined, ["choice"] as const);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const choice = held?.data.choice;
  const configure = held?.can.configure;
  const action = useAction(held);
  const [draft, setDraft] = useState<{ key: string; confirmed: boolean }>();
  const key = isCodexAstra && value ? `${workspace}:${conversation ?? "new"}:${value.provider}:${value.thinking}` : undefined;
  const current = key && draft?.key === key ? draft : undefined;
  const existing = choice && choice.target.conversation === conversation && choice.target.provider === value?.provider ? choice : undefined;
  const active = existing?.enabled ?? current?.confirmed ?? false;
  const disabled = !!busy || action.pending || (!!session && !configure);

  useEffect(() => {
    if (draft && (draft.key !== key || (!draft.confirmed && (disabled || existing?.enabled)))) setDraft(undefined);
  }, [draft, key, disabled, existing?.enabled]);

  // New has no worker until Send. Bind the confirmed choice to that exact
  // session before Pi hands it the draft or navigates away from the editor.
  async function beforeFirstSend(session: SessionId, ctx: Context) {
    await host.root(async root => {
      const mode = withTicks(await root.get(Mode, { session }), "read", "configure");
      if (!mode) throw new Error(t("unavailable"));
      const target = (await until(mode.choice, choice => choice !== null, root))?.target;
      if (!target || target.provider !== value?.provider) throw new Error(t("changed"));
      await mode.set({ target, enabled: true }, root);
    }, withAbortSignal(AbortSignal.timeout(30000), ctx));
  }

  const mode: ThinkingMode | undefined = key && (!session || existing) ? {
    label: t("label"), active, disabled,
    enable: () => setDraft({ key, confirmed: false }),
    leave(then) {
      if (disabled) return;
      if (!existing) { setDraft(undefined); then(); return; }
      if (!configure) return;
      void action.overlap(ctx => configure.set({ target: existing.target, enabled: false }, ctx))
        .then(result => { if (result.kind === "done") then(); });
    },
    beforeFirstSend,
  } : undefined;

  // Ctrl+K searches commands, not the choices inside the Thinking level page.
  useCommand(enable, mode && !disabled && !active ? mode.enable : undefined);
  useCommand(disable, mode && !disabled && active ? () => mode.leave(() => {}) : undefined);

  return <>
    <CodexAstra.Provider value={isCodexAstra}>{children(mode)}</CodexAstra.Provider>
    {mode && !disabled && !active && current && <ConfirmSheet title={t("confirm")}
      text={t("cost")} act={t("accept")} danger={false} onClose={() => setDraft(draft => draft?.confirmed ? draft : undefined)}
      onConfirm={async ctx => {
        if (!session) { setDraft({ ...current, confirmed: true }); return; }
        if (!existing || !configure) throw new Error(t("unavailable"));
        await configure.set({ target: existing.target, enabled: true }, ctx);
      }} />}
    <ErrorLine text={action.error} />
  </>;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  command(self, enable);
  command(self, disable);
  self.contribute(Components, [componentOf<ThinkingScope>({ name: "pi.providers.thinking-mode" }, AstraMode)]);
});
