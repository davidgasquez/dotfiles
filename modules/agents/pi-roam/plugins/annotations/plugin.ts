import { plugin } from "@earendil-works/pi-roam/v1";

export const annotations = plugin("david.annotations");

export const messages = annotations.messages({ en: {
  label: "Add context",
  placeholder: "Add context…",
} });
