import { PluginError, sessionOf } from "@earendil-works/pi-roam/v1";
import { LABEL_MAX, mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { SessionMention, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { LinkIcon } from "@earendil-works/pi-roam/v1/web";
import type { RailAction, RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { copyMentionParts } from "@earendil-works/pi-roam/v1/web/mentions";
import { messages, sessionKeys } from "./plugin.ts";

function isSession(row: RailRow): row is Extract<RailRow, { kind: "workspace" }> {
  return row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name && row.presence.kind === "present";
}

export const copySession: RailAction = {
  id: sessionKeys.id("copy-mention"), title: messages.message("copy"), order: 80,
  icon: LinkIcon, appliesTo: isSession,
  async run(row) {
    if (!isSession(row)) return;
    const label = row.name.replace(/\s+/gu, " ").trim().slice(0, LABEL_MAX).replace(/[\uD800-\uDBFF]$/, "") || "Session";
    const part = mentionPart(SessionMention, { session: sessionOf(row.workspace) }, label);
    // Use the browser's copy event: Pi reads its custom data type through clipboardData
    // on paste. Async Clipboard's web-prefixed types aren't the same clipboard format.
    let written = false;
    const write = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.clipboardData) return;
      event.clipboardData.setData("text/plain", `@${label}`);
      copyMentionParts(event.clipboardData, [part]);
      written = true;
    };
    window.addEventListener("copy", write, { capture: true, once: true });
    try {
      if (document.execCommand("copy") && written) return;
    } catch {
      // A browser may disable programmatic copies. Do not silently substitute plain text.
    } finally {
      window.removeEventListener("copy", write, true);
    }
    throw new PluginError(sessionKeys.id("copy-failed"), "Could not copy session mention", {
      message: messages.message("copyFailed"),
    });
  },
};
