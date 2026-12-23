import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { plugin, slotOf, useAction, useHeld, useHost, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import { Discover } from "./automatic.tsx";
import { monogram, parseChoice, PNG } from "./icons.ts";
import { Icons } from "./plugin.ts";
import styles from "./icons.module.css";

export type Target = { workspace: WorkspaceId; name: string };
const web = plugin("david.project-icons");
const legacy = web.pageSlot<string | null>("icon", {
  initial: null, stored: { version: 1, parse: parseChoice },
});
// Automatic assets live only until the next page load, never in browser storage.
export const detected = web.pageSlot<string | null | undefined>("detected-asset", { initial: undefined });

export function useChoice(workspace: WorkspaceId) {
  return useHeld(Icons, { workspace }, ["choice"]);
}

function useOverride(workspace: WorkspaceId) {
  const host = useHost();
  const [previous] = usePageSlot(legacy, workspace);
  const hold = useChoice(workspace);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const choice = held?.data.choice;
  const api = held?.plain;
  const { overlap } = useAction(api);
  useEffect(() => {
    if (!api || !previous) return;
    if (choice?.chosen) slotOf(host, legacy, workspace).remove();
    else void overlap(ctx => api.save({ icon: previous, importing: true }, ctx));
  }, [api, choice, host, overlap, previous, workspace]);
  // Only null means Automatic. Don't start scanning while a synced override is loading.
  return choice?.chosen ? choice.icon : previous ?? (hold.kind === "loading" ? undefined : null);
}

export function Logo({target, preview, className = ""}: {
  target: Target; preview?: string | null; className?: string;
}) {
  const saved = useOverride(target.workspace);
  const [asset, setAsset] = usePageSlot(detected, target.workspace);
  const override = preview === undefined ? saved : preview;
  const icon = override ?? asset;
  const {text, hue} = monogram(target.name);
  return <span aria-hidden="true" data-project-icon="" className={`${styles.icon} ${className}`}>
    {override === null && asset === undefined && <Discover workspace={target.workspace} done={setAsset} />}
    {icon?.startsWith(PNG) ?
      <img alt="" draggable={false} src={icon} /> : icon ??
      <span className={styles.initials} style={{color:`light-dark(hsl(${hue} 65% 34%), hsl(${hue} 72% 75%))`}}>{text}</span>}
  </span>;
}
