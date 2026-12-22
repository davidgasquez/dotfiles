import { appendedPath, type Context, type WorkspaceId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { type PlainAccess, useAction, useHeld, useThings } from "@earendil-works/pi-roam/v1/web";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect } from "react";
import { MAX_BYTES } from "./icons.ts";
import { thumbnail } from "./images.ts";

const filesOf = ["favicon.svg", "favicon.png", "icon.svg", "icon.png", "logo.svg", "logo.png"];

// Only immediate, conventional local assets. Use the signed-in reader's Files
// access, not an unrestricted server plugin or paths supplied by repo config.
async function discover(files: PlainAccess<typeof Files>, root: string, ctx: Context) {
  const dirs = [root];
  for (const folder of dirs) {
    const listed = await files.complete({ folder, prefix: "" }, ctx);
    if (listed.folder !== folder) continue;
    const entries = listed.entries.filter(e => !e.placed);
    if (folder === root) {
      for (const name of ["public", "assets"]) {
        if (entries.some(e => e.name === name && e.kind === "directory")) dirs.push(appendedPath(root, name)!);
      }
    }
    for (const name of filesOf) {
      if (!entries.some(e => e.name === name && e.kind === "file")) continue;
      const found = await files.entry({folder, name}, ctx);
      if (found.kind !== "present" || found.entry.kind !== "file" || found.entry.size > MAX_BYTES) continue;
      const {url} = await files.download({ path: appendedPath(folder, name)!, lasts: "once" }, ctx);
      const res = await fetch(url, { signal: ctx.abortSignal, redirect: "error" });
      if (!res.ok || Number(res.headers.get("content-length")) > MAX_BYTES) continue;
      const icon = await thumbnail(await res.blob(), name).catch(() => null);
      if (icon) return icon;
    }
  }
  return null;
}

const deviceKind = { kind: ThisDevice } as const;
export function Discover({workspace, done}: {workspace: WorkspaceId; done: (value: string | null) => void}) {
  const nearest = useNearestDefaults(workspace);
  const devices = useThings(workspace, deviceKind);
  const here = devices.kind === "ready" ? devices.rows[0]?.thing : undefined;
  const choice = nearest.kind === "ready" && nearest.home === workspace ? nearest.defaults?.location : null;
  const local = choice?.kind === "folder" && String(choice.location.machine) === here ? choice.location : undefined;
  const held = useHeld(Files, local ? {workspace, machine: local.machine} : undefined, [] as const);
  const files = held.kind === "ready" ? held.held.plain : undefined;
  const {overlap} = useAction(files);
  const folder = local?.folder;
  useEffect(() => {
    if (!files || !folder) return;
    const controller = new AbortController();
    void overlap(ctx => discover(files, folder, withAbortSignal(controller.signal, ctx))).then(result => {
      if (!controller.signal.aborted) done(result.kind === "done" ? result.value : null);
    });
    return () => controller.abort();
  }, [files, folder, overlap, done]);
  return null;
}
