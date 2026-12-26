import { defineFacet, invalid, obj, opt, resolvedPath, str } from "@earendil-works/pi-roam/v1";
import { defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { inlineMedia, namespace, show } from "./plugin.ts";
import { maxBytes, mediaKind } from "./media.ts";

const input = obj({ path: str({ min: 1, max: 640 }), alt: opt(str({ max: 160 })) });
const preview = defineTool({
  name: show,
  scope: "main",
  description: "Show a local image, video or audio file inline. Pass its final path (relative to the working folder or absolute) and optional accessible description. PNG, JPEG, WebP, GIF or AVIF up to 24 MiB; MP4, M4V, MOV, WebM, OGV, MP3, M4A, AAC, WAV, FLAC, OGG, OGA or Opus stream in the browser. No URLs. The reader needs Files access.",
  parameters: input,
  structuredOutputSchema: input,
  replay: "safe",
  subject: (_args, outcome) => {
    const result = outcome?.structuredOutput;
    return result && typeof result === "object" && !Array.isArray(result) ? { ...result } : {};
  },
  execute: async ({ path, alt }, api, ctx) => {
    const started = performance.now();
    let success = false;
    try {
      const env = api.env;
      const kind = mediaKind(path);
      if (!env || !kind)
        throw invalid("args", "Choose a supported local media file on the conversation's machine.");
      const full = resolvedPath(env.cwd, path);
      if (!full) throw invalid("args", "Could not resolve the media path.");
      // fileInfo is lstat. Check the target on this machine, preserving the
      // requested name (including its extension) as Files does for downloads.
      const real = await env.canonicalPath(full, ctx);
      if (!real.ok) throw invalid("args", "Choose an existing media file.");
      const result = await env.fileInfo(real.value, ctx);
      if (!result.ok || result.value.kind !== "file")
        throw invalid("args", "Choose an existing media file.");
      if (kind === "image" && result.value.size > maxBytes) throw invalid("args", "Choose an image no larger than 24 MiB.");
      const item = { path: full, ...(alt ? { alt } : {}) };
      if (full.length > 640 || JSON.stringify(item).length > 1000)
        throw invalid("args", "Shorten the media path or description.");
      const answer = answered(item);
      success = true;
      return answer;
    } finally {
      const outcome = success ? "success" : ctx.abortSignal?.aborted ? "cancelled" : "error";
      process.stderr.write(`local.inline-media: task=show outcome=${outcome} ms=${Math.round(performance.now() - started)}\n`);
    }
  },
});

export default defineFacet((_host, self) => {
  self.contribute(HarnessPlugins, [defineExtension({
    name: inlineMedia.id("preview"),
    namespace: { name: namespace, description: "Show saved images, video and audio inline. Call show after generating media; Markdown only links to files." },
    tools: [preview],
  })]);
});
