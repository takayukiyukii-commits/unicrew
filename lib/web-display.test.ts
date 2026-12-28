// @vitest-environment node
import { expect, it } from "vitest";
import { webDisplay, webWidth } from "./web-display";
import { pageDisplay } from "./preview-display";
const rect = { left: 10, top: 100, width: 500, height: 600, scrollLeft: 0 };
it("端末の拡大とアプリの文字の拡大を2重にかけない", () => {
  const display = pageDisplay({ previewWidth: "phone", previewZoom: 1.5, previewTheme: "dark" });
  expect(webWidth(display, 1.3)).toBeCloseTo(450);
  expect(webDisplay(rect, display, 1.3, 1.3)).toEqual({
    bounds: { x: 46, y: 130, width: 585, height: 780 },
    pageWidth: 585, scrollX: 0, zoom: 1.5, theme: "dark",
  });
});
it("横長のページは窓の中だけをスクロール。窓より小さい時は中央に収める", () => {
  expect(webDisplay({ ...rect, scrollLeft: 1500 }, pageDisplay({ previewWidth: "desktop" }), 1.5, 1)).toMatchObject({
    pageWidth: 1920, scrollX: 1170, bounds: { width: 750, x: 15 },
  });
  expect(webDisplay(rect, pageDisplay({ previewWidth: "phone" }), 1, 1)?.bounds).toEqual({
    x: 65, y: 100, width: 390, height: 600,
  });
  expect(webDisplay(rect, pageDisplay({}), 1, 1)?.bounds.width).toBe(500);
  for (const r of [{ top: 8 }, { left: -1 }, { width: 12 }, { height: 4 }, { height: NaN }])
    expect(webDisplay({ ...rect, ...r }, pageDisplay({}), 1, 1)).toBeUndefined();
});
