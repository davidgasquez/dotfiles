import { defineFacet, invalid, isFullPath, obj, opt, resolvedPath, str } from "@earendil-works/pi-roam/v1";
import { defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { inlineImages, maxBytes, namespace, raster, show } from "./plugin.ts";

const input = obj({ path: str({ min: 1, max: 640 }), alt: opt(str({ max: 160 })) });
const preview = defineTool({
  name: show,
  scope: "main",
  description: "Show a local image inline in the conversation. Pass the final file path (relative to the working folder or absolute) and optional alt text. PNG, JPEG, WebP, GIF or AVIF, up to 24 MiB. No URLs. The reader needs Files access.",
  parameters: input,
  structuredOutputSchema: input,
  replay: "safe",
  subject: (_args, outcome) => {
    const result = outcome?.structuredOutput;
    return result && typeof result === "object" && !Array.isArray(result) ? { ...result } : {};
  },
  execute: async ({ path, alt }, api, ctx) => {
    const env = api.env;
    if (!env || !raster(path) || path.includes("://") || path.startsWith("~"))
      throw invalid("path", "Choose a local raster image on the conversation's machine.");
    const full = isFullPath(path) ? resolvedPath(path, "") : resolvedPath(env.cwd, path);
    const result = await env.fileInfo(full, ctx);
    if (!result.ok || result.value.kind !== "file" || result.value.size > maxBytes)
      throw invalid("path", "Choose an existing image file no larger than 24 MiB.");
    const item = { path: full, ...(alt ? { alt } : {}) };
    if (full.length > 640 || JSON.stringify(item).length > 1000)
      throw invalid("path", "Shorten the image path or description.");
    return answered(item);
  },
});

export default defineFacet((_host, self) => {
  self.contribute(HarnessPlugins, [defineExtension({
    name: inlineImages.id("preview"),
    namespace: { name: namespace, description: "Show saved images inline to the user. Call show after generating an image; Markdown images are links only." },
    tools: [preview],
  })]);
});
