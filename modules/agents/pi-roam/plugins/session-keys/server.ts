import { readlink, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { defineFacet, PI_WORKSPACE, RolePlaces, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, OneThing } from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { DesktopProject } from "./plugin.ts";

// The launcher serializes requests and leaves a short-lived symlink. No path
// comes from the browser, and only the owner can consume the shortcut.
export default defineFacet(host => {
  host.serve(DesktopProject, (_params, _principal, _admitted, self) => {
    const device = self.get(OneThing, { kind: ThisDevice.name }).thing;
    return {
      async take(_, ctx) {
        const here = device.value;
        if (!here || !process.env.XDG_RUNTIME_DIR) return null;
        const request = join(process.env.XDG_RUNTIME_DIR, "pi-roam-project");
        const folder = await readlink(request).catch(() => null);
        if (!folder) return null;
        const started = performance.now();
        let outcome: "success" | "missing" | "cancelled" | "error" = "error";
        try {
          const places = await ctx.get(RolePlaces, {
            under: PI_WORKSPACE, kind: Project.name, containers: false, makes: "", activity: false,
          });
          const list = await places.list.watch(ctx);
          const rows = list.value.rows;
          await list.stop();
          const matches: WorkspaceId[] = [];
          for (const { workspace } of rows) {
            const choice = (await nearestDefaults(workspace, ctx)).location;
            if (choice?.kind !== "folder" || choice.location.machine !== here) continue;
            if (await realpath(choice.location.folder).catch(() => null) === folder) matches.push(workspace);
          }
          if (await readlink(request).catch(() => null) !== folder) {
            outcome = "cancelled";
            return null;
          }
          try {
            if (matches.length !== 1) {
              await rename(request, `${request}.missing`);
              outcome = "missing";
              return null;
            }
            await unlink(request);
            outcome = "success";
            return matches[0]!;
          } catch (error) {
            // A second tab or the launcher's timeout already took it.
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            outcome = "cancelled";
            return null;
          }
        } finally {
          if (outcome === "error" && ctx.abortSignal?.aborted) outcome = "cancelled";
          process.stderr.write(`david.sessionkeys: task=desktop_project outcome=${outcome} ms=${Math.round(performance.now() - started)}\n`);
        }
      },
    };
  }, { admit: admitOwner });
});
