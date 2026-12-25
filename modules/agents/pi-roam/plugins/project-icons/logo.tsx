import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useHeld, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { Discover } from "./automatic.ts";
import { monogram, PNG } from "./icons.ts";
import { Icons } from "./plugin.ts";
import { iconsWeb as web, type Target } from "./contract.web.ts";
import styles from "./icons.module.css";

// Automatic assets live only until the next page load, never in browser storage.
export const detected = web.pageSlot<string | null | undefined>("detected-asset", { initial: undefined });

export function useChoice(workspace: WorkspaceId) {
  return useHeld(Icons, { workspace }, ["choice", "shared"]);
}

export function Logo({target, preview, className = ""}: {
  target: Target; preview?: string | null; className?: string;
}) {
  const hold = useChoice(target.workspace);
  // Only null means Automatic. Don't scan while a synced override is loading.
  const saved = hold.kind === "ready" ? hold.held.data.choice.icon ?? hold.held.data.shared.icon
    : hold.kind === "loading" ? undefined : null;
  const [asset, setAsset] = usePageSlot(detected, target.workspace);
  const override = preview === undefined ? saved : preview;
  const icon = override ?? asset;
  const {text, hue} = monogram(target.name);
  return <span aria-hidden="true" data-project-icon="" className={`${styles.icon} ${className}`}>
    {override === null && asset === undefined && <Discover workspace={target.workspace} done={setAsset} />}
    {icon?.startsWith(PNG) ?
      <img alt="" draggable={false} src={icon} /> : icon ??
      <span className={styles.initials} style={{color:`light-dark(oklch(36% .11 ${hue}), oklch(86% .09 ${hue}))`}}>{text}</span>}
  </span>;
}
