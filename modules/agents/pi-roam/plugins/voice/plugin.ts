import { obj, oneOf, plugin, type Static, str } from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";

export const voice = plugin("david.voice");
export const ASTRA = "gpt-6.3-astra";

// A clip travels with its draft and then with the sent mention, not as prompt
// text or a machine path. Leave room for the rest of the 1 MiB Chord frame.
export const MAX_BYTES = 384 * 1024;
export const Clip = obj({
  mime: oneOf("audio/webm", "audio/ogg", "audio/mp4"),
  data: str({ min: 4, max: 512 * 1024, pattern: "^[A-Za-z0-9+/]+={0,2}$" }),
});
export type Clip = Static<typeof Clip>;
export const Recording = defineMentionType(voice.id("clip"), Clip);
export const messages = voice.messages({ en: {
  toggle: "Toggle voice recording",
  start: "Record voice for GPT-6.3 Astra on Codex (up to 1:30)",
  stop: "Stop and attach recording",
  send: "Stop and send recording",
  cancel: "Discard recording",
  waiting: "Waiting for microphone permission",
  play: "Play voice message",
  pause: "Stop playback",
  unavailable: "Recording needs HTTPS or localhost and a supported browser.",
  denied: "Allow microphone access in your browser and try again.",
  failed: "Could not record. Check your microphone and try again.",
  large: "Recording too large. Try a shorter message.",
  playback: "Could not play this recording.",
  label: (duration: string) => "Voice " + duration,
} });
