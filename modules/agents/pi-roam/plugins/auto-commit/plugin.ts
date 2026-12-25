import { plugin } from "@earendil-works/pi-roam/v1";

export const autoCommit = plugin("david.auto-commit");

export const messages = autoCommit.messages({ en: {
  label: "Auto-commit",
  menuLabel: "Commit",
  hint: "Review, commit and push changes",
  busy: "Auto-commit is available when Pi finishes working",
  unavailable: "Auto-commit requires a working folder and permission to send messages.",
} });
