import { imageSize } from "image-size";
import type { Size } from "./annotation";

const formats: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp",
  ico: "image/x-icon", avif: "image/avif", svg: "image/svg+xml",
};

export function imageDimensions({ width, height }: Size) {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
    width <= 8192 && height <= 8192 && width * height <= 16_000_000;
}

// SVG も画像としてのみ扱う。文書の一部や別の窓には展開しない。
export function imageBlob(file: string, bytes: ArrayBuffer) {
  const extension = file.split(".").pop()?.toLowerCase();
  const format = extension === "jpeg" ? "jpg" : extension;
  if (!format || !Object.hasOwn(formats, format) || !bytes.byteLength) throw Error("REVIEW_FILE");
  if (bytes.byteLength > (format === "svg" ? 1 : 16) * 1024 * 1024) throw Error("REVIEW_SIZE");
  const result = imageSize(new Uint8Array(bytes));
  if (result.type !== format) throw Error("REVIEW_FILE");
  if (!imageDimensions(result) || result.images?.some((size) => !imageDimensions(size))) throw Error("REVIEW_SIZE");
  if (format === "svg" && /<!ENTITY/i.test(new TextDecoder().decode(bytes))) throw Error("REVIEW_FILE");
  return new Blob([bytes], { type: formats[format] });
}
