import { defineFacet, isFullPath, lastName, resolvedPath, Translations } from "@earendil-works/pi-roam/v1";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { type PlainAccess, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useFileLink } from "@earendil-works/pi-roam/v1/web/files";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ItemCall, PathChip, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useImageURL } from "./image-url.ts";
import { ComposerImages } from "./composer.tsx";
import { inlineImages, raster, show } from "./plugin.ts";
import styles from "./preview.module.css";

const messages = inlineImages.messages({ en: {
  shown: "Showed image", showing: "Showing image", failed: "Preview unavailable", loading: "Loading image…",
} });

// A fresh single-use file URL for this viewer only. Never persist URLs or bytes in tool arguments.
function Preview({ files, path, alt }: { files: PlainAccess<typeof Files>; path: string; alt: string }) {
  const { t } = useMessages(messages);
  const open = useFileLink(path);
  const [src, failed] = useImageURL(files, path);
  if (!src) return <small>{t(src === null ? "failed" : "loading")}</small>;
  const image = <img className={styles.image} alt={alt} src={src} decoding="async" onError={failed} />;
  return open ? <button className={styles.open} type="button" onClick={e => open(undefined, e.currentTarget)}>{image}</button> : image;
}

function ImageCard({ call }: { call: ItemCall }) {
  const { t } = useMessages(messages);
  const where = useConversationLocation(call.session, undefined);
  const location = where.kind === "ready" ? where.chosen : null;
  const hold = useHeld(Files, location ? { workspace: call.session, machine: location.machine } : undefined, [] as const);
  const fields = call.subject ?? (call.args.kind === "object" ? call.args.value : undefined);
  const given = fields?.path;
  if (typeof given !== "string" || !raster(given)) return null;
  const path = location && !isFullPath(given) ? resolvedPath(location.folder, given) : given;
  if (!path) return null;
  const name = lastName(path);
  const alt = typeof fields?.alt === "string" && fields.alt ? fields.alt : name;
  return <figure className={styles.card}>
    {hold.kind === "ready" && isFullPath(path) ? <Preview key={path} files={hold.held.plain} path={path} alt={alt} /> :
      <small>{t(where.kind === "loading" || (location && hold.kind === "loading") ? "loading" : "failed")}</small>}
    <figcaption><PathChip path={path} label={name} /></figcaption>
  </figure>;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "controls", part: inlineImages.id("thumbnails"), component: ComposerImages });
  toolCard(self, show, {
    standalone: true, item: ImageCard,
    describe: () => ({kind: "tool", verb: messages.message("shown")}),
    running: () => ({kind: "tool", verb: messages.message("showing")}),
  });
});
