import { plugin } from "@earendil-works/pi-roam/v1";

export const autoCommit = plugin("david.auto-commit");

export const messages = autoCommit.messages({ en: {
  label: "Auto-commit",
  hint: "Review and commit changes locally",
  busy: "Auto-commit is available when Pi finishes working",
  title: (folder: string) => "Auto-commit in " + folder + "?",
  detail: "Ask a Pi subagent to review and commit only staged changes, or this session’s changes if nothing is staged. No push. See chat for the result.",
  confirm: "Commit locally",
} });
