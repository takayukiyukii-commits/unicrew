import { describe, expect, it } from "vitest";
import { placeCard, type Box } from "./card-place";

const box = (left: number, top: number, width: number, height: number): Box => ({ left, top, right: left + width, bottom: top + height });
const fits = (at: ReturnType<typeof placeCard>, view: { width: number; height: number }) =>
  at.left >= 0 && at.top >= 0 && at.left + at.width <= view.width && at.top + at.height <= view.height;

describe("会話の詳細カードの置き場所", () => {
  it("ふつうの窓では、会話の欄の右上・ボタンの下に出す", () => {
    const view = { width: 1536, height: 816 };
    const at = placeCard(box(1250, 6, 32, 32), box(256, 0, 1280, 816), view);
    expect(at).toEqual({ left: 1220, top: 44, width: 304, height: 760 });
    expect(fits(at, view)).toBe(true);
  });

  it("右にページの欄を出していても、会話の欄からはみ出さず、ボタンの真下に掛かる", () => {
    const view = { width: 1280, height: 816 };
    const area = box(256, 0, 434, 816);
    const button = box(560, 6, 32, 32);
    const at = placeCard(button, area, view);
    expect(at.left + at.width).toBeLessThanOrEqual(area.right);
    expect(at.left).toBeLessThanOrEqual(button.left);
    expect(at.left + at.width).toBeGreaterThanOrEqual(button.right);
  });

  it("ボタンが欄の左にあるときは、離れて右端に出さない", () => {
    const at = placeCard(box(300, 40, 32, 32), box(256, 0, 1000, 816), { width: 1256, height: 816 });
    expect(at.left).toBe(300);
  });

  it("広い欄を拡大しても、右の専用欄から会話にせり出さず画面内に収める", () => {
    const view = { width: 1366, height: 620 };
    const at = placeCard(box(850, 8, 40, 40), box(-22, 0, 1388, 775), view, true);
    expect(at.left + at.width).toBe(1354);
    expect(fits(at, view)).toBe(true);
  });

  it.each([
    ["とても狭い欄", box(0, 0, 280, 700), { width: 280, height: 700 }],
    ["低い窓", box(0, 0, 900, 300), { width: 900, height: 300 }],
    ["欄が窓より広い", box(-40, 0, 1400, 700), { width: 1200, height: 700 }],
    ["端末を下に並べて欄が低い", box(256, 0, 900, 260), { width: 1156, height: 816 }],
  ])("%s でも、窓の外へ出ない", (_, area, view) => {
    const at = placeCard(box(area.right - 120, 6, 32, 32), area, view);
    expect(fits(at, view)).toBe(true);
    expect(at.width).toBeGreaterThan(200);
    expect(at.height).toBeGreaterThanOrEqual(240);
  });
});
