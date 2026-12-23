import { IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { InfoIcon, pageHold, Popover, RefreshIcon, useAction, useHeld, usePageView, usePopup } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useState } from "react";
import { PluginSettings } from "./settings.tsx";
import { Summary, tldr } from "./plugin.ts";
import styles from "./summary.module.css";

const notices = {
  empty: "There are no messages to summarize yet.",
  unavailable: "Pi can't use the recap model here. Choose a model in Plugins under Thread TL;DR.",
  thinking: "The recap model needs more thinking. Choose a higher level in Plugins under Thread TL;DR.",
  changed: "The conversation or model changed. Try again for the current thread.",
  failed: "Pi couldn't write a recap. Try again in a moment.",
};

function Recap({ session, conversation }: { session: SessionId; conversation: ConversationKey }) {
  const hold = useHeld(Summary, { session }, ["latest"] as const);
  const latest = hold.kind === "ready" ? hold.held.data.latest : null;
  const send = hold.kind === "ready" ? hold.held.can.send : undefined;
  const { run, pending } = useAction(send);
  const popup = usePopup();
  // Read the live snapshot directly. Opening the popover never starts a request.
  const result = latest?.conversation === conversation ? latest.result : undefined;
  const [notice, setNotice] = useState<string>();
  useEffect(() => { setNotice(undefined); }, [latest, popup.open]);
  if (!send) return null;
  const label = notice ? "Try again" : result ? "Update recap" : "Generate recap";
  async function update() {
    if (!send || pending) return;
    setNotice(undefined);
    const reply = await run(ctx => send.summarize({ conversation }, ctx));
    if (reply.kind === "failed") setNotice(notices.failed);
    if (reply.kind === "done" && reply.value.kind !== "ready") setNotice(notices[reply.value.kind]);
  }
  return <TitleBarItem id={tldr.id("trigger")}>
    <Popover.Root popup={popup}>
      <Popover.Trigger data-tldr="" data-tldr-turn={latest?.turn} openOnHover delay={0} closeDelay={180}
        render={<IconButton hierarchy="tertiary" aria-label="Thread recap" className={styles.info} />}>
        <InfoIcon />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={6}>
          <Popover.Popup className={styles.panel} data-tldr-panel="" aria-label="Thread recap">
            <div role="status" dir="auto" className={styles.body}>
              {result && <ul>{result.text.split("\n").map((line, index) => <li key={index}>{line}</li>)}</ul>}
              {(pending || notice || !result) && <div className={styles.note}>
                {pending ? "Summarizing…" : notice ?? "No recap yet. Use the refresh icon to write one."}
              </div>}
            </div>
            <IconButton hierarchy="tertiary" className={styles.refresh} disabled={pending}
              aria-label={label} title={label} onClick={update}>
              <RefreshIcon />
            </IconButton>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </TitleBarItem>;
}

function SessionButton({ session }: { session: SessionId }) {
  const chat = useMainConversation(session);
  return chat.kind === "ready" ? <Recap key={chat.main} session={session} conversation={chat.main} /> : null;
}

function Header() {
  const page = usePageView();
  if (page.kind !== "app" || page.app.id !== "pi.coding.app" || page.focus?.kind !== "workspace") return null;
  if (![undefined, "~side", "~thing", "~c"].includes(page.piece[0])) return null;
  const leaf = page.path.at(-1);
  return leaf?.kind === SessionWorkspace.name ? <SessionButton key={leaf.workspace} session={sessionOf(leaf.workspace)} /> : null;
}

export default defineFacet((_host, self) => {
  pageHold(self, Header);
  pageHold(self, PluginSettings);
});
