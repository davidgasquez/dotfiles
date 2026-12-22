import { plugin } from "@earendil-works/pi-roam/v1";

export const inlineImages = plugin("david.inline-images");
export const namespace = "david__inline_images";
export const show = `${namespace}__show`;
export const maxBytes = 24 * 1024 * 1024;
export const raster = (path: string) => /\.(png|jpe?g|webp|gif|avif)$/i.test(path) && !/[\x00-\x1f]/.test(path);
