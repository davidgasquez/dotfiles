import { plugin } from "@earendil-works/pi-roam/v1";

export const draftsPlugin = plugin("david.drafts");

export const messages = draftsPlugin.messages({ en: {
  discard: (name: string) => "Discard draft: " + name,
  open: (name: string) => "Draft: " + name,
} });
