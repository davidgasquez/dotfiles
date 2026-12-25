import { MAX_BYTES } from "./icons.ts";

function dimensions(w: number, h: number) {
  if (!(w > 0 && h > 0 && w <= 16384 && h <= 16384 && w*h <= 16777216)) throw Error("Invalid image dimensions");
}

// Read intrinsic sizes before decoding. Give scalable, viewBox-only art
// a concrete viewport rather than relying on a browser's default 300×150.
async function sizedSvg(blob: Blob) {
  const root = new DOMParser().parseFromString(await blob.text(), "image/svg+xml").documentElement;
  if (!(root instanceof SVGSVGElement)) throw Error("Invalid SVG");
  const box = root.viewBox.baseVal;
  const length = (axis: "width" | "height") =>
    !root.hasAttribute(axis) || root.getAttribute(axis)?.endsWith("%") ? box[axis] : root[axis].baseVal.value;
  const w = length("width"), h = length("height");
  dimensions(w, h);
  for (const [axis, value] of [["width", w], ["height", h]] as const) {
    root.setAttribute(axis, String(value));
    root.style.setProperty(axis, value + "px", "important");
  }
  return new Blob([new XMLSerializer().serializeToString(root)], { type: "image/svg+xml" });
}

export async function checkPng(blob: Blob) {
  const header = new DataView(await blob.slice(0, 24).arrayBuffer());
  if (blob.size < 45 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) throw Error("Invalid PNG");
  dimensions(header.getUint32(16), header.getUint32(20));
  // Some decoders accept an incomplete stream. Require PNG's final IEND.
  const end = new DataView(await blob.slice(-12).arrayBuffer());
  if (end.getUint32(0) || end.getUint32(4) !== 0x49454e44 || end.getUint32(8) !== 0xae426082) throw Error("Truncated PNG");
}

// Load SVG in the browser's image-only context (never inject markup), then
// keep just a 64px transparent raster, not a local path, active SVG or huge file.
export async function thumbnail(blob: Blob, name: string): Promise<string> {
  if (!blob.size || blob.size > MAX_BYTES || !/\.(svg|png)$/i.test(name)) throw Error("Unsupported icon");
  const svg = /\.svg$/i.test(name);
  if (svg) blob = await sizedSvg(blob);
  else await checkPng(blob);
  const url = URL.createObjectURL(blob.slice(0, blob.size, svg ? "image/svg+xml" : "image/png"));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const w = image.naturalWidth, h = image.naturalHeight;
    dimensions(w, h);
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
