import { plugin } from "@earendil-works/pi-roam/v1";

export const sessionKeys = plugin("david.sessionkeys");

export const messages = sessionKeys.messages({ en: {
  next: "Next session", previous: "Previous session", copy: "Copy",
  scratch: "New session without a project",
  archive: "Archive current session immediately",
  copyFailed: "Could not copy the mention. Drag the session into the message instead.",
} });
