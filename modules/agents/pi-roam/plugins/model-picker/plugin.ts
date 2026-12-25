import { plugin } from "@earendil-works/pi-roam/v1";

export const messages = plugin("david.model-picker").messages({ en: {
  model: "Model", choose: "Choose model", loading: "Loading…", none: "No model",
  providers: "Providers", add: "Add provider", search: "Search all models…",
  results: "All providers", empty: "No models available", missing: "Unavailable", noMatch: "No matching models",
  thinking: "Thinking", off: "Off", minimal: "Minimal", low: "Low", medium: "Medium",
  high: "High", xhigh: "Extra high", max: "Max",
} });
