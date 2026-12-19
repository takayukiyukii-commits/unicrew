import { pageWidths, type PageDisplay } from "./preview-display";
import type { WebDisplay } from "./web-view";

// 親窓の倍率と、閲覧中のページだけの倍率を分けて計算する。
export function webWidth(display: PageDisplay, hostScale: number) {
  const width = display.customWidth ?? pageWidths[display.size];
  return width === "100%" ? undefined : width * display.zoom / hostScale;
}
export function webDisplay(box: { left: number; top: number; width: number; height: number; scrollLeft: number },
  display: PageDisplay, ratio: number, hostScale: number): WebDisplay | undefined {
  const page = webWidth(display, hostScale) ?? box.width;
  const inside = Math.min(box.width, page);
  const x = Math.round((box.left + (box.width - inside) / 2) * ratio);
  const y = Math.round(box.top * ratio);
  const width = Math.floor(inside * ratio);
  const height = Math.floor(box.height * ratio);
  const pageWidth = Math.round(page * ratio);
  const scrollX = Math.min(pageWidth - width, Math.max(0, Math.round(box.scrollLeft * ratio)));
  if (![x, y, width, height, pageWidth, scrollX].every(Number.isFinite)
    || width < 32 || height < 24 || x < 0 || y < 24 || pageWidth > 65536) return;
  return { bounds: { x, y, width, height }, pageWidth, scrollX, theme: display.theme, zoom: display.zoom };
}
