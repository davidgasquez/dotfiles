import { defineFacet, isFullPath, lastName, resolvedPath, Translations } from "@earendil-works/pi-roam/v1";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { pageHold, type PlainAccess, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useFileLink } from "@earendil-works/pi-roam/v1/web/files";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type CardCall, type ItemCall, PathChip, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { PreviewHold, useImageURL } from "./image-url.ts";
import { ComposerMedia } from "./composer.tsx";
import { SentMedia } from "./sent.tsx";
import { messages } from "./messages.ts";
import { inlineMedia, show } from "./plugin.ts";
import { Stream } from "./player.tsx";
import { mediaKind } from "./media.ts";
import styles from "./preview.module.css";

function file(call: CardCall) {
  const path = call.subject?.path ?? (call.args.kind === "object" ? call.args.value.path : undefined);
  return typeof path === "string" && mediaKind(path) ? path : undefined;
}

// A fresh single-use file URL for this viewer only. Never persist URLs or bytes in tool arguments.
function Preview({ files, path, alt }: { files: PlainAccess<typeof Files>; path: string; alt: string }) {
  const { t } = useMessages(messages);
  const open = useFileLink(path);
  const [src, failed] = useImageURL(files, path);
  if (!src) return <small>{t(src === null ? "failed" : "loading")}</small>;
  const image = <img className={styles.image} alt={alt} src={src} loading="lazy" decoding="async" onError={failed} />;
  return open ? <button className={styles.open} type="button" onClick={e => open(undefined, e.currentTarget)}>{image}</button> : image;
}

function MediaCard({ call }: { call: ItemCall }) {
  const { t } = useMessages(messages);
  const where = useConversationLocation(call.session, undefined);
  const location = where.kind === "ready" ? where.chosen : null;
  const hold = useHeld(Files, location ? { workspace: call.session, machine: location.machine } : undefined, [] as const);
  const fields = call.subject ?? (call.args.kind === "object" ? call.args.value : undefined);
  const given = file(call);
  if (!given) return null;
  const kind = mediaKind(given);
  if (!kind) return null;
  const path = location && !isFullPath(given) ? resolvedPath(location.folder, given) : given;
  if (!path) return null;
  const name = lastName(path);
  const alt = typeof fields?.alt === "string" && fields.alt ? fields.alt : name;
  return <figure className={styles.card}>
    {hold.kind === "ready" && isFullPath(path) ? (kind === "image" ?
      <Preview key={path} files={hold.held.plain} path={path} alt={alt} /> :
      <Stream key={path} files={hold.held.plain} path={path} label={alt} kind={kind} />) :
      <small>{t(where.kind === "loading" || (location && hold.kind === "loading") ? "loading" : "failed")}</small>}
    <figcaption><PathChip path={path} label={name} /></figcaption>
  </figure>;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  pageHold(self, PreviewHold);
  pageHold(self, SentMedia);
  composerPart(self, { slot: "below", part: inlineMedia.id("thumbnails"), component: ComposerMedia });
  // Render old calls without registering a second agent tool.
  for (const tool of [show, "david__inline_media__show", "david__inline_images__show"]) toolCard(self, tool, {
    standalone: true, item: MediaCard,
    file,
    describe: call => ({ kind: "file", verb: messages.message("shown"), object: file(call) }),
    running: call => ({ kind: "file", verb: messages.message("showing"), object: file(call) }),
  });
});
