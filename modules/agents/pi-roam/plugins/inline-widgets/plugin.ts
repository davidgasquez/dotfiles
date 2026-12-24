import { plugin } from "@earendil-works/pi-roam/v1";

export const inlineWidgets = plugin("david.inline-widgets");

export const messages = inlineWidgets.messages({ en: {
  loading: "Loading widget…", unavailable: "Widget unavailable",
  expand: "Open widget in side pane", retry: "Retry",
} });
