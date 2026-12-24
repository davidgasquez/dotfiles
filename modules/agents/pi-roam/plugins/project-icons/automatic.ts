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
export async function discover(files: PlainAccess<typeof Files>, root: string, ctx: Context) {
  const dirs = [root];
  for (const folder of dirs) {
    ctx.abortSignal?.throwIfAborted();
    let listed;
    try {
      listed = await files.complete({ folder, prefix: "" }, ctx);
    } catch {
      ctx.abortSignal?.throwIfAborted();
      // Even if listing is denied, entry may allow a known name.
    }
    if (listed && listed.folder !== folder) continue;
    // Pi Files 1.11 returns at most 20 completions even when partial is false.
    // Skip absent names only on a short, complete listing; entry never follows the final link.
    const entries = !listed || listed.partial || listed.entries.length >= 20 ? undefined : listed.entries.filter(e => !e.placed);
    for (const name of filesOf) {
      if (entries && !entries.some(e => e.name === name && e.kind === "file")) continue;
      ctx.abortSignal?.throwIfAborted();
      try {
        const found = await files.entry({folder, name}, ctx);
        if (found.kind !== "present" || found.entry.kind !== "file" || found.entry.size > MAX_BYTES) continue;
        const {url} = await files.download({ path: appendedPath(folder, name)!, lasts: "once" }, ctx);
        const res = await fetch(url, { signal: ctx.abortSignal, redirect: "error" });
        if (!res.ok || Number(res.headers.get("content-length")) > MAX_BYTES) continue;
        const icon = await thumbnail(await res.blob(), name);
        if (icon) return icon;
      } catch {
        // A missing, unreadable or malformed candidate doesn't rule out the next.
        ctx.abortSignal?.throwIfAborted();
      }
    }
    if (folder !== root) continue;
    for (const name of ["public", "assets"]) {
      if (entries) {
        if (!entries.some(e => e.name === name && e.kind === "directory")) continue;
      } else {
        try {
          const found = await files.entry({folder, name}, ctx);
          if (found.kind !== "present" || found.entry.kind !== "directory") continue;
        } catch {
          ctx.abortSignal?.throwIfAborted();
          continue;
        }
      }
      dirs.push(appendedPath(root, name)!);
    }
  }
  return null;
}

// All surfaces holding Files for this workspace and machine share one page snapshot.
// They write the same page slot, so only the first reader needs to publish the result.
const scans = new WeakMap<PlainAccess<typeof Files>, { folder: string; controller: AbortController; readers: number }>();
const NO_READ = [] as const;
const deviceKind = { kind: ThisDevice } as const;
export function Discover({workspace, done}: {workspace: WorkspaceId; done: (value: string | null) => void}) {
  const nearest = useNearestDefaults(workspace);
  const devices = useThings(workspace, deviceKind);
  const here = devices.kind === "ready" ? devices.rows[0]?.thing : undefined;
  const choice = nearest.kind === "ready" && nearest.home === workspace ? nearest.defaults?.location : null;
  const local = choice?.kind === "folder" && String(choice.location.machine) === here ? choice.location : undefined;
  const held = useHeld(Files, local ? {workspace, machine: local.machine} : undefined, NO_READ);
  const files = held.kind === "ready" ? held.held.plain : undefined;
  const {overlap} = useAction(files);
  const folder = local?.folder;
  // A disabled hold stays loading. Only wait for dependencies still needed.
  const waiting = (devices.kind === "loading" || !!here) && (nearest.kind === "loading" ||
    (choice?.kind === "folder" && (devices.kind === "loading" || (!!folder && held.kind === "loading"))));
  useEffect(() => {
    if (!files || !folder) {
      if (!waiting) done(null);
      return;
    }
    let scan = scans.get(files);
    if (!scan || scan.folder !== folder) {
      scan?.controller.abort();
      const controller = new AbortController();
      scan = { folder, controller, readers: 0 };
      scans.set(files, scan);
      void overlap(ctx => discover(files, folder, withAbortSignal(controller.signal, ctx))).then(result => {
        if (!controller.signal.aborted) done(result.kind === "done" ? result.value : null);
      });
    }
    scan.readers++;
    return () => {
      if (--scan.readers === 0 && scans.get(files) === scan) {
        scans.delete(files);
        scan.controller.abort();
      }
    };
  }, [files, folder, overlap, done, waiting]);
  return null;
}
