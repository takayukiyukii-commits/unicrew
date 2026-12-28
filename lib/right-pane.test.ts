// @vitest-environment node
import { describe, expect, it } from "vitest";
import { clampPane, paneKey, paneRange, paneWidth } from "./right-pane";

describe("右側の境界", () => {
  it("左へ動かすと右が広がり、右へ動かすと狭まる", () => {
    const range = paneRange("web", 1080, false)!;
    expect(paneKey("ArrowLeft", 460, false, range)).toBe(476);
    expect(paneKey("ArrowRight", 460, true, range)).toBe(396);
    expect(paneKey("ArrowLeft", 719, true, range)).toBe(720);
    expect(paneKey("ArrowRight", 322, true, range)).toBe(320);
    expect(paneKey("Home", 400, false, range)).toBe(320);
    expect(paneKey("End", 400, false, range)).toBe(720);
    expect(paneKey("Enter", 460, false, range)).toBeNull();
    expect(paneKey("Tab", 460, false, range)).toBeUndefined();
  });
  it("本文の幅を残す。重ねたときは窓の両端の余白を残す", () => {
    expect(paneRange("review", 1080, false)?.max).toBe(720);
    expect(paneRange("web", 1080, true)?.max).toBe(1060);
    expect(paneRange("side", 1540, false)).toEqual({ min: 260, max: 1148 });
    expect(paneRange("terminal", 1100, false)?.max).toBe(580);
    expect(paneRange("preview", 1100, false)?.max).toBe(940);
    expect(paneRange("review", 610, false)).toBeUndefined();
  });
  it("狭めたときに表示だけを制限し、不正な保存値は使わない", () => {
    const preferred = paneWidth(770)!;
    expect(clampPane(preferred, paneRange("web", 940, false)!)).toBe(580);
    expect(clampPane(preferred, paneRange("web", 1550, false)!)).toBe(770);
    for (const bad of [-10, 0, 9.5, Infinity, NaN, 100000, "480", null, {}]) expect(paneWidth(bad)).toBeUndefined();
  });
});
