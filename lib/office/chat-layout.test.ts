// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chatLayout, chatWidth, DEFAULT_PANEL, panelFor, updatePanel } from "./chat-layout";

describe("会話から左右の欄を開く", () => {
  it("左右の余白を含めて本文を中央に置けるときだけ右欄を常設する", () => {
    const wide = chatLayout(2560, 16, false, false, DEFAULT_PANEL, false);
    expect(wide).toEqual({ left: true, leftFloats: false, room: true, right: true, overlay: false });
    for (const rem of [14.4, 16, 20.8]) {
      const fit = Math.ceil(256 + (280 + 16 + 16) * 2 + 46 * rem);
      expect(chatLayout(fit, rem, false, false, DEFAULT_PANEL, false).room).toBe(true);
      expect(chatLayout(fit - 1, rem, false, false, DEFAULT_PANEL, false).room).toBe(false);
      expect(chatLayout(fit - 256, rem, true, false, DEFAULT_PANEL, false).room).toBe(true);
      expect(chatLayout(fit - 256, rem, false, false, DEFAULT_PANEL, false).right).toBe(false);
    }
  });

  it("広めの会話幅に合わせて右欄を畳む。全幅では開いたときだけ重ねる", () => {
    const panel = { ...DEFAULT_PANEL, popoverOpen: true };
    for (const rem of [14.4, 16, 20.8]) {
      const fit = Math.ceil(256 + (280 + 16 + 16) * 2 + 72 * rem);
      expect(chatLayout(fit, rem, false, false, DEFAULT_PANEL, false, undefined, "wide").right).toBe(true);
      expect(chatLayout(fit - 1, rem, false, false, DEFAULT_PANEL, false, undefined, "wide").right).toBe(false);
      expect(chatLayout(fit - 1, rem, false, false, panel, false, undefined, "wide").overlay).toBe(true);
      expect(chatLayout(fit - 256, rem, true, false, panel, false, undefined, "wide").overlay).toBe(false);
      expect(chatLayout(4800, rem, false, false, DEFAULT_PANEL, false, undefined, "full").right).toBe(false);
      expect(chatLayout(4800, rem, false, false, panel, false, undefined, "full").overlay).toBe(true);
      expect(chatLayout(fit, rem, false, false, panel, false, true, "full").overlay).toBe(false);
    }
    for (const value of [null, {}, [], 72, "other", "comfortable"]) expect(chatWidth(value)).toBe("comfortable");
    for (const value of ["wide", "full"]) expect(chatWidth(value)).toBe(value);
  });

  it("狭い場合は左右の欄を重ねて開ける。横に端末を開いている間は右欄を隠す", () => {
    const panel = { ...DEFAULT_PANEL, popoverOpen: true };
    expect(chatLayout(360, 20.8, false, false, DEFAULT_PANEL, false)).toEqual({
      left: false, leftFloats: true, right: false, overlay: false, room: false,
    });
    expect(chatLayout(490, 16, false, true, DEFAULT_PANEL, false).left).toBe(true);
    expect(chatLayout(830, 16, false, false, panel, false)).toEqual({
      left: true, leftFloats: false, right: true, overlay: true, room: false,
    });
    expect(chatLayout(2560, 16, false, false, panel, true)).toMatchObject({ room: false, right: false, overlay: false });
  });

  it("ページは会話と並べ、狭いときだけ重ねる。幅を変えても閉じない", () => {
    for (const width of [360, 640, 820, 900, 1024, 1100, 1200, 1400, 1560, 2200]) {
      expect(chatLayout(width, 16, false, false, DEFAULT_PANEL, false, true))
        .toMatchObject({ right: true, overlay: width < 256 + 56 * 16 });
      expect(chatLayout(width, 16, false, false, DEFAULT_PANEL, false, false).right).toBe(false);
      expect(chatLayout(width, 16, false, false, DEFAULT_PANEL, true, true).right).toBe(false);
    }
  });

  it("表示は会話ごとに独立し、既定に戻したら余計な記録を残さない", () => {
    const closed = updatePanel({}, "one", { inlineOpen: false });
    const second = updatePanel(closed, "two", { popoverOpen: true });
    expect(panelFor(second, "one")).toEqual({ inlineOpen: false, popoverOpen: false });
    expect(panelFor(second, "two")).toEqual({ inlineOpen: true, popoverOpen: true });
    expect(panelFor(second, "three")).toBe(DEFAULT_PANEL);
    expect(updatePanel(second, "one", { inlineOpen: false })).toBe(second);
    expect(updatePanel(second, "two", { popoverOpen: false })).toEqual(closed);
    expect(updatePanel(closed, "one", { inlineOpen: true })).toEqual({});
    expect(panelFor({}, "constructor")).toBe(DEFAULT_PANEL);
    expect(panelFor(updatePanel({}, "__proto__", { inlineOpen: false }), "__proto__").inlineOpen).toBe(false);
  });
});
