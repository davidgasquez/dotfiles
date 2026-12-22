# Inline Images

Use `await tools.david__inline_images__show({path: "image.png", alt: "A riverside city at dawn"})` after saving an image. This adds a standalone transcript preview and a path chip. Click the preview to open the original in Files.

This is a display tool, independent of image generation. It uses the current main conversation machine and each viewer's Files permissions. The transcript retains a path, not a snapshot. Moving the file or changing machines may break the preview. Raster images up to 24 MiB only; no external image URLs. Disable Inline Images in Plugins to remove the tool.

In the composer, a thumbnail strip appears above the text for image file mentions and uploads. Select a thumbnail for a larger preview. Its × removes just that image chip through the editor, so Undo works. Files held for a new session use temporary browser URLs; landed mentions use the viewer's Files access. The strip does not upload files itself or change the outgoing message.

In sent messages, pictures are shown above the words and filename chips. Previews load the file identified by each saved mention using the viewer’s Files permissions. Selecting one activates the file chip's existing viewer. If the file is unavailable, the original chip remains.

Identical simultaneous previews within the same live Files access share one request. A page may reuse an in-memory image for up to 30 seconds (48 items or 32 MiB, whichever is reached first). Each new request group still checks Files.info, including the resolved path, size and modification time. If a replacement preserves all three, the previous preview may be shown until expiry. Nothing is written to disk by the cache, and no download ticket is cached. Closing the last pending preview cancels its request. Run `node --test preview-pool.test.mjs` with Node 24.
Mounted previews of the exact same authorized Blob now share a reference-counted browser object URL. This lets the browser reuse its image resource, including its intrinsic size and decoding work, across duplicates. The last unmount revokes that URL even if the bounded byte cache still has the Blob. No independent decoded-image cache is kept.
