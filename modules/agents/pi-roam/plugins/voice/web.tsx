import { Composer, IconButton, Mention } from "@earendil-works/elanor-react";
import { defineFacet, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { CloseIcon, type Command, command, namedContext, StopCircleIcon, useCommand, useCommandKeys, useMessages } from "@earendil-works/pi-roam/v1/web";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { type ChipProps, type MentionChip, mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useContext, useEffect, useRef, useState } from "react";
import { type Clip, MAX_BYTES, messages, Recording, voice } from "./plugin.ts";
import styles from "./styles.module.css";

const toggleVoice: Command = {
  id: voice.id("toggle"), title: messages.message("toggle"), icon: Mic, keys: ["ctrl+alt+m"],
};

function Mic() {
  return <svg style={{ width: 16, height: 16 }} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <rect x="9" y="2" width="6" height="13" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
  </svg>;
}

function Player({ subject, label }: ChipProps<Clip>) {
  const { t } = useMessages(messages);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef<AudioContext | null>(null);
  function close() {
    void active.current?.close();
    active.current = null;
  }
  useEffect(() => close, [subject.data]);
  async function toggle() {
    if (active.current) { close(); setPlaying(false); return; }
    setFailed(false);
    let audio: AudioContext | undefined;
    try {
      audio = new AudioContext();
      active.current = audio;
      setPlaying(true);
      const source = audio.createBufferSource();
      const bytes = Uint8Array.from(atob(subject.data), c => c.charCodeAt(0));
      source.buffer = await audio.decodeAudioData(bytes.buffer);
      if (active.current !== audio) return;
      source.connect(audio.destination);
      source.onended = () => {
        if (active.current === audio) { close(); setPlaying(false); }
      };
      source.start();
    } catch {
      if (audio && active.current !== audio) return;
      close();
      setPlaying(false);
      setFailed(true);
    }
  }
  const action = t(playing ? "pause" : "play");
  return <Mention data-chip-kind="mention" data-mention-type={Recording.name}
    render={<button type="button" className={styles.player} aria-label={action + ": " + label}
      title={action} onClick={toggle} />}>
    {failed ? t("playback") : (playing ? "■ " : "▶ ") + label}
  </Mention>;
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(blob);
  });
}

const formats = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];
function clock(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

// A screen lock hides the page just like switching apps. Keep recording if the
// browser permits it, and request a fresh screen wake lock on return. A denied
// lock (e.g. low battery) must never prevent recording.
function keepScreenAwake(signal: AbortSignal) {
  if (!navigator.wakeLock) return;
  let pending: Promise<WakeLockSentinel | undefined> | undefined;
  function update() {
    if (signal.aborted || document.hidden) {
      // Stop can win the race with a pending request.
      void pending?.then(lock => lock?.release()).catch(() => {});
      pending = undefined;
    } else {
      pending ??= navigator.wakeLock.request("screen").catch(() => undefined);
    }
  }
  signal.addEventListener("abort", update);
  document.addEventListener("visibilitychange", update, { signal });
  update();
}

// The picker covers both New and existing conversations. Its catalog can be
// briefly empty after a phone wakes: gate Start and Send, not a live capture.
const CodexAstra = namedContext<boolean>("david.openai.codex-astra", false);

function Recorder({ focus }: ComposerButtonProps) {
  const { t } = useMessages(messages);
  const selected = useContext(CodexAstra);
  const actions = Composer.useActions<MentionChip>();
  const current = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [recording, setRecording] = useState<{ finish?: (submit?: Event) => void }>();
  const [elapsed, setElapsed] = useState(0);

  function cancel() {
    current.current?.abort();
    current.current = null;
    setRecording(undefined);
  }
  useEffect(() => () => current.current?.abort(), []);
  useEffect(() => {
    if (!error) return;
    const timeout = setTimeout(() => setError(""), 6000);
    return () => clearTimeout(timeout);
  }, [error]);

  async function record() {
    if (current.current) return;
    setError("");
    const format = typeof MediaRecorder !== "undefined" && formats.find(f => MediaRecorder.isTypeSupported(f));
    if (!format || !navigator.mediaDevices?.getUserMedia) return setError(t("unavailable"));
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;
    setRecording({});
    const fail = (why: string) => {
      if (!signal.aborted) { cancel(); setError(why); }
    };
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }, { capture: true, signal });
    window.addEventListener("pagehide", cancel, { signal });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      // Capture ends before the last chunk arrives. The outer signal can still
      // discard the clip while the recorder drains or the draft is encoded.
      const capture = new AbortController();
      const release = () => capture.abort();
      capture.signal.addEventListener("abort", () => stream.getTracks().forEach(track => track.stop()));
      if (signal.aborted) return release();
      signal.addEventListener("abort", release);
      const recorder = new MediaRecorder(stream, { mimeType: format, audioBitsPerSecond: 24000 });
      const mime = format.split(";")[0] as Clip["mime"];
      const chunks: Blob[] = [];
      let size = 0;
      const started = performance.now();
      const seconds = () => (performance.now() - started) / 1000;
      let stopped: { duration: number; submit?: Event } | undefined;
      const finish = (submit?: Event) => {
        if (capture.signal.aborted || recorder.state === "inactive") return;
        stopped = { duration: seconds(), submit };
        recorder.stop();
        release();
      };
      recorder.ondataavailable = event => {
        if (signal.aborted) return;
        size += event.data.size;
        if (size > MAX_BYTES) return fail(t("large"));
        chunks.push(event.data);
        // Some browsers ignore the bitrate hint. Leave space for the final chunk.
        if (size > MAX_BYTES - 32768) finish();
      };
      recorder.onerror = () => fail(t("failed"));
      recorder.onstop = async () => {
        release();
        if (signal.aborted) return;
        const duration = stopped?.duration ?? seconds();
        const blob = new Blob(chunks, { type: mime });
        if (!blob.size || duration < 0.25) return fail(t("failed"));
        try {
          const data = await base64(blob);
          if (signal.aborted) return;
          const clip = { kind: "mention", type: Recording.name, id: uuidv7(),
            label: t("label", clock(Math.max(1, Math.round(duration)))), subject: { mime, data } } as const;
          if (!actions.insert(clip, { space: true, at: "end" })) return fail(t("failed"));
          cancel();
          if (stopped?.submit) actions.submit(stopped.submit);
          else if (!document.hidden) focus();
        } catch { fail(t("failed")); }
      };
      recorder.start(1000);
      keepScreenAwake(capture.signal);
      setElapsed(0);
      setRecording({ finish });
      const tick = setInterval(() => setElapsed(Math.floor(seconds())), 250);
      const limit = setTimeout(finish, 90000);
      capture.signal.addEventListener("abort", () => { clearInterval(tick); clearTimeout(limit); });
    } catch (e) {
      fail(t(e instanceof DOMException && e.name === "NotAllowedError" ? "denied" : "failed"));
    }
  }

  const finish = recording?.finish;
  const stop = finish && (() => finish());
  useCommand(toggleVoice, recording ? stop ?? cancel : selected ? record : undefined);
  const keys = useCommandKeys(toggleVoice);
  if (!selected && !recording) return null;
  const label = t(stop ? "stop" : "start");
  const title = keys ? `${label} · ${keys}` : label;

  return <span className={styles.controls}>
    {error && <span role="alert" className={styles.error}>{error}</span>}
    {recording ? <>
      <IconButton hierarchy="tertiary" aria-label={t("cancel")} title={t("cancel")} onClick={cancel}><CloseIcon /></IconButton>
      <span role="timer" className={styles.time} title={t(stop ? "stop" : "waiting")}>{stop ? clock(elapsed) : "…"}</span>
      {finish && <>
        <IconButton hierarchy="tertiary" semantic="negative" density="default" data-voice-stop=""
          aria-label={label} title={title} onClick={stop}><StopCircleIcon /></IconButton>
        <Composer.Submit data-composer-send="" data-voice-send="" disabled={!selected} aria-label={t("send")} title={t("send")}
          onClick={event => {
            // Defer the composer's normal submit until the clip is in the draft.
            event.preventDefault();
            finish(event.nativeEvent);
          }} />
      </>}
    </> : <IconButton hierarchy="tertiary" density="default" data-voice-start=""
      aria-label={label} title={title} onClick={record}><Mic /></IconButton>}
  </span>;
}

function Control(props: ComposerButtonProps) {
  // Switching away from this pane in Pi should still release the microphone;
  // the phone locking or the keyboard moving the controls offscreen should not.
  const shown = usePaneShown();
  const { disabled, readOnly } = Composer.useStatus();
  const attached = Composer.useValue<MentionChip, boolean>(parts =>
    parts.some(p => typeof p !== "string" && p.type === Recording.name));
  if (!shown || disabled || readOnly || attached) return null;
  const { workspace, conversation } = props.where;
  return <Recorder key={`${workspace}:${conversation}`} {...props} />;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  command(self, toggleVoice);
  mentionType(self, Recording, { title: messages.message("play"), icon: Mic, chip: Player });
  composerPart(self, { slot: "controls", part: voice.id("mic"), component: Control });
});
