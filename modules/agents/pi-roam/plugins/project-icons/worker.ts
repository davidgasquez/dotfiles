import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentKind, agentTool, BACKGROUND_CONTEXT, type Context, contribute, defineFacet, invalid, nullable, obj, oneOf, resolvedPath, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { chord, defineExtension, type ExecutionEnv, type ImageProcessor, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { trackUpdate } from "./diagnostics.ts";
import { MAX_BYTES, parseIcon, PNG } from "./icons.ts";
import { checkPng } from "./images.ts";
import { ProjectDefault, projectIcons } from "./plugin.ts";

// Stdin gives librsvg no base URL: it can't read files beside the icon on the worker.
function rasterize(svg: Uint8Array, signal?: AbortSignal): Promise<Buffer> {
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
  return new Promise((resolve, reject) => {
    const child = execFile(join(data, "pi-roam/rsvg-convert"), ["-a", "-w", "64", "-h", "64"],
      { encoding: "buffer", signal, timeout: 5000, maxBuffer: 65536 }, (error, stdout) => {
        if (error) reject(invalid("args", "Could not render SVG with rsvg-convert."));
        else resolve(stdout);
      });
    child.stdin!.on("error", reject).end(svg);
  });
}

async function importImage(env: ExecutionEnv, path: string, images: ImageProcessor, ctx: Context) {
  const full = resolvedPath(env.cwd, path);
  if (!full || !/\.(svg|png)$/i.test(path) || /^[a-z]+:/i.test(path))
    throw invalid("args", "Use one emoji, a local SVG or PNG path, or null.");
  const file = await env.openBinaryReader(full, { noFollow: true }, ctx);
  if (!file.ok) throw invalid("args", "Choose a readable, regular image file.");
  const bytes = await file.value.read(0, MAX_BYTES + 1, ctx).finally(() => file.value.close(BACKGROUND_CONTEXT));
  if (!bytes.ok || !bytes.value.length || bytes.value.length > MAX_BYTES)
    throw invalid("args", "Choose a non-empty image up to 2 MiB.");
  if (/\.svg$/i.test(path)) return PNG + (await rasterize(bytes.value, ctx.abortSignal)).toString("base64");
  await checkPng(new Blob([Uint8Array.from(bytes.value)]));
  // Ask for a fresh encoding even for small PNGs: don't publish the original metadata.
  const thumb = await images.prepare(bytes.value, "application/octet-stream", { maxWidth: 64, maxHeight: 64, maxBytes: 64000 });
  if (thumb?.mimeType !== "image/png") throw invalid("args", "Invalid PNG.");
  return PNG + thumb.data;
}

export default defineFacet(host => {
  contribute(host, projectIcons.id("tools"), self => {
    const runtime = self.registry(WorkerRuntime);
    self.contribute(HarnessPlugins, [defineExtension({
      name: projectIcons.id("tools"),
      namespace: { name: agentKind(projectIcons.name), description: "Set or reset a Coding project's shared icon." },
      tools: [defineTool({
        name: agentTool(projectIcons.name, "set"),
        description: "Set the shared icon of a Coding project (workspace from workspaces or project make; requires Rename). Pass one emoji or symbol, a local SVG/PNG path on the conversation machine (up to 2 MiB; only the thumbnail is shared), or null for automatic. Personal overrides take priority.",
        parameters: obj({ workspace: WorkspaceId, icon: nullable(str({ min: 1, max: 4096 })) }),
        structuredOutputSchema: obj({ workspace: WorkspaceId, mode: oneOf("automatic", "symbol", "image") }),
        execute: ({ workspace, icon }, api, context) => trackUpdate("set_shared", context, () => chord(async ctx => {
          const project = await ctx.get(ProjectDefault, { workspace });
          let value = icon === null ? null : parseIcon(icon);
          if (value === undefined) {
            if (!api.env || !icon) throw invalid("args", "Image imports need a conversation machine.");
            value = await importImage(api.env, icon, runtime.value.images, context);
          }
          await project.set({ icon: value }, ctx);
          return answered({ workspace, mode: value === null ? "automatic" : value.startsWith(PNG) ? "image" : "symbol" });
        }, context)),
      })],
    })]);
  });
});
