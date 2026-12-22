import { MAX_BYTES } from "./icons.ts";

// Load SVG in the browser's image-only context (never inject markup), then
// keep just a 64px transparent raster, not a local path, active SVG or huge file.
export async function thumbnail(blob: Blob, name: string): Promise<string> {
  if (!blob.size || blob.size > MAX_BYTES || !/\.(svg|png)$/i.test(name)) throw Error("Unsupported icon");
  const svg = /\.svg$/i.test(name);
  if (!svg) {
    const header = new DataView(await blob.slice(0, 24).arrayBuffer());
    if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(16) * header.getUint32(20) > 16777216) throw Error("Invalid or oversized PNG");
  }
  const url = URL.createObjectURL(blob.slice(0, blob.size, svg ? "image/svg+xml" : "image/png"));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const w = image.naturalWidth, h = image.naturalHeight;
    if (!w || !h) throw Error("Empty image");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    const scale = 64 / Math.max(w, h);
    ctx.drawImage(image, (64-w*scale)/2, (64-h*scale)/2, w*scale, h*scale);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}
