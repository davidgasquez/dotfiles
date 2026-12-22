import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { plugin, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { Discover } from "./automatic.tsx";
import { monogram, parseChoice, PNG } from "./icons.ts";
import styles from "./icons.module.css";

export type Target = { workspace: WorkspaceId; name: string };
const web = plugin("david.project-icons");
export const choice = web.pageSlot<string | null>("icon", {
  initial: null, stored: { version: 1, parse: parseChoice },
});
// Automatic assets live only until the next page load, never in browser storage.
export const detected = web.pageSlot<string | null | undefined>("detected-asset", { initial: undefined });

export function Logo({target, preview, className = ""}: {
  target: Target; preview?: string | null; className?: string;
}) {
  const [saved] = usePageSlot(choice, target.workspace);
  const [asset, setAsset] = usePageSlot(detected, target.workspace);
  // A live slot can outlast removed presets during a hot reload.
  const override = preview === undefined ? (saved?.startsWith("brand:") ? null : saved) : preview;
  const icon = override ?? asset;
  const {text, hue} = monogram(target.name);
  return <span aria-hidden="true" data-project-icon="" className={`${styles.icon} ${className}`}>
    {!override && asset === undefined && <Discover workspace={target.workspace} done={setAsset} />}
    {icon?.startsWith(PNG) ?
      <img alt="" draggable={false} src={icon} /> : icon ??
      <span className={styles.initials} style={{color:`light-dark(hsl(${hue} 65% 34%), hsl(${hue} 72% 75%))`}}>{text}</span>}
  </span>;
}
