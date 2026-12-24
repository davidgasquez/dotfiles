import { plugin } from "@earendil-works/pi-roam/v1";

export const autoCommit = plugin("david.auto-commit");

export const messages = autoCommit.messages({ en: {
  label: "Auto-commit",
  hint: "Review, commit and push changes",
  busy: "Auto-commit is available when Pi finishes working",
  title: (folder: string, machine: string) => "Auto-commit in " + folder + " on " + machine + "?",
  detail: "Ask a Pi subagent to review and commit only staged changes, or this session’s changes if nothing is staged. Push only the new commit to the current branch’s upstream. See chat for the result.",
  confirm: "Commit and push",
} });
