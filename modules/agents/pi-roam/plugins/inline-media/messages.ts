import { inlineMedia } from "./plugin.ts";

export const messages = inlineMedia.messages({ en: {
  shown: "Showed media", showing: "Showing media", failed: "Preview unavailable", loading: "Loading preview…",
  attached: "Attached media", close: "Close preview", retry: "Retry",
  preview: (label: string) => "Preview " + label,
  remove: (label: string) => "Remove " + label,
  playback: (label: string) => "Playback unavailable · " + label,
} });
