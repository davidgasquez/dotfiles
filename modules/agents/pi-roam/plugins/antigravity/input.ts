import type { PersonId, SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type ConversationKey, INPUT_ENTRY, inputAuthor, inputMentions, saidParts } from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";

type Settings = Extract<SessionSettings, { known: true }>;

// One slot per successful send; duplicates allow separate reports for separate tasks.
export function grantPeerReply(pending: readonly SessionId[], target: SessionId) {
  return [...pending, target].slice(-64);
}

// Only the registered main conversation can start a delegated task. Reports and notes from
// registered children, or expected replies from contacted sessions, may continue a resumed
// conversation, but cannot open one on their own.
function source(
  entry: EntryRecord,
  owner: PersonId,
  settings: Settings,
  key: ConversationKey,
  resumed: boolean,
  pending: SessionId[],
  reporters: Set<SessionId>,
) {
  const who = inputAuthor(entry);
  if (who?.kind === "person" && who.person === owner) return "";
  if (who?.kind === "conversation" && who.main && who.conversation === settings.main && key !== settings.main) {
    return "Task from the main Pi agent:\n";
  }
  if (resumed && (who?.kind === "subagent" || who?.kind === "conversation") && who.conversation !== key) {
    const child = settings.conversations.get(who.conversation);
    if (child?.name && child.name === who.name) {
      const status = who.kind === "subagent" ? who.outcome : "message";
      return `Pi subagent ${JSON.stringify(child.name)} (${status}):\n`;
    }
  }
  if (resumed && key === settings.main && who?.kind === "agent") {
    const index = pending.indexOf(who.session);
    if (index !== -1) {
      pending.splice(index, 1);
      reporters.add(who.session);
      return `Reply from Pi session ${JSON.stringify(who.name)} (${who.session}):\n`;
    }
  }
  throw new Error("Antigravity requires the owner, a task from this session’s main agent, or an expected reply.");
}

// Use committed metadata, not typed @labels or sender tags. Forward only Roam's own bounded
// text snapshots of readable local files/folders; never re-read a path or include the chat digest.
export function submitted(entries: readonly EntryRecord[], owner: PersonId, settings: Settings,
  key: ConversationKey, machine: MachineId, resumed: boolean, peers: readonly SessionId[] = []) {
  const inputs = entries.filter(entry => entry.kind === INPUT_ENTRY);
  if (!inputs.length) throw new Error("Antigravity needs a new message.");
  // Validate the entire batch on a copy. Invalid inputs never spend permissions.
  const pending = [...peers];
  const reporters = new Set<SessionId>();
  let fromOwner = false;
  const text = inputs.map(entry => {
    const prefix = source(entry, owner, settings, key, resumed, pending, reporters);
    if (!prefix) fromOwner = true;
    const message = entry.model?.[0];
    if (message?.role !== "user" || typeof message.content === "string") throw new Error("Expected a text message for Antigravity.");
    const [part, extra] = saidParts(message.content, entry);
    if (part?.type !== "text" || extra || !part.text.trim()) throw new Error("Expected a text message for Antigravity.");
    let blocks = 0;
    for (const mention of inputMentions(entry)) {
      const { subject, outcome } = mention;
      if (prefix || mention.type !== "pi.files.file" || !subject || typeof subject !== "object" ||
          !("machine" in subject) || subject.machine !== machine || !("path" in subject) || typeof subject.path !== "string") {
        throw new Error("Antigravity supports only local file and folder mentions.");
      }
      if ((outcome !== "expanded" && outcome !== "cut") || !mention.blocks) {
        throw new Error("Roam could not include this file or folder. Check access or send fewer mentions.");
      }
      blocks += mention.blocks;
    }
    if (!blocks) return prefix + part.text;
    const snapshots = message.content.slice(-blocks).map(block => {
      if (block.type !== "text") throw new Error("Antigravity only accepts text files and folders, not images.");
      return block.text;
    });
    return [part.text, ...snapshots].join("\n");
  }).join("\n\n");
  return { text, last: inputs.at(-1)!.id, pending, reporters, fromOwner };
}
