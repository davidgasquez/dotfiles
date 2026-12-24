# Inline Media

After saving an image, video or audio file, call `await tools.local__inline_media__show({path: "demo.mp4", alt: "A tour of the new controls"})`. This adds a standalone preview and a path chip. Use `alt` for an accessible description. Click an image or the file chip to open the original in Files. Earlier Inline Images and Inline Media calls still render; only the new tool is offered to agents.

- Images: PNG, JPEG, WebP, GIF and AVIF up to 24 MiB.
- Video: MP4, M4V, MOV, WebM and OGV. Audio: MP3, M4A, AAC, WAV, FLAC, OGG, OGA and Opus. Playback depends on browser codec support. No autoplay or transcoding.

Only local file paths on the main conversation's machine are accepted, relative to the working folder or absolute. The transcript stores paths, not copies or download URLs. Moving a file or changing machines can break a preview. Each viewer needs Files access. Players near the viewport request a viewer-specific Files URL valid for a day of ranged reads, including seeks. Retry requests a fresh URL. Streams use native controls and metadata preloading, not the image byte cache.

In the composer, select a thumbnail or audio tile to expand it. Its × removes just that attachment through the editor, so Undo works. Files held for a new session use temporary browser URLs; the plugin permits `blob:` for audio and video on the page for this purpose. It does not upload files or change the outgoing message. In sent messages, even for read-only viewers, previews use the original machine and path recorded in each file mention. The original chips remain available even if playback fails.

Image requests share a bounded in-memory cache per page (30 seconds, 48 items or 32 MiB). Each new group checks Files access, resolved path, size and modification time. A replacement preserving all three may be stale until expiry. Concurrent requests within the same Files access are shared. The last pending preview cancels its request; the last mounted preview of a Blob revokes its shared object URL. No independent decoded-image cache is kept.

Run `PI_ROAM_BROWSER_TESTS=1 modules/agents/pi-roam/check-plugins.sh` from the repository root for the plugin suite including Chromium playback tests.
