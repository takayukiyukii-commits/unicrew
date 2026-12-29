// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chatLayout, chatWidth, DEFAULT_PANEL, OPENED_PANEL, panelFor, updatePanel } from "./chat-layout";

describe("会話から左右の欄を開く", () => {
  it("右の資料の欄は押すまで出さない。詳細のカードが最初から出る場所に重ねない", () => {
    for (const width of [1536, 1717, 1920, 2560]) {
      expect(chatLayout(width, 16, false, false, DEFAULT_PANEL, false)).toMatchObject({ right: false, overlay: false });
    }
    expect(chatLayout(2560, 16, false, false, DEFAULT_PANEL, false).room).toBe(true);
  });

  it("左右の余白を含めて本文を中央に置けるときだけ右欄を常設する", () => {
    const wide = chatLayout(2560, 16, false, false, OPENED_PANEL, false);
    expect(wide).toEqual({ left: true, leftFloats: false, room: true, right: true, overlay: false });
    for (const rem of [14.4, 16, 20.8]) {
      const fit = Math.ceil(256 + (280 + 16 + 16) * 2 + 46 * rem);
      expect(chatLayout(fit, rem, false, false, OPENED_PANEL, false).room).toBe(true);
      expect(chatLayout(fit - 1, rem, false, false, OPENED_PANEL, false).room).toBe(false);
      expect(chatLayout(fit - 256, rem, true, false, OPENED_PANEL, false).room).toBe(true);
      expect(chatLayout(fit - 256, rem, false, false, OPENED_PANEL, false).right).toBe(false);
    }
  });

  it("広めの会話幅に合わせて右欄を畳む。全幅では開いたときだけ重ねる", () => {
    const panel = { ...DEFAULT_PANEL, popoverOpen: true };
    for (const rem of [14.4, 16, 20.8]) {
      const fit = Math.ceil(256 + (280 + 16 + 16) * 2 + 72 * rem);
      expect(chatLayout(fit, rem, false, false, OPENED_PANEL, false, undefined, "wide").right).toBe(true);
      expect(chatLayout(fit - 1, rem, false, false, OPENED_PANEL, false, undefined, "wide").right).toBe(false);
      expect(chatLayout(fit - 1, rem, false, false, panel, false, undefined, "wide").overlay).toBe(true);
      expect(chatLayout(fit - 256, rem, true, false, panel, false, undefined, "wide").overlay).toBe(false);
      expect(chatLayout(4800, rem, false, false, OPENED_PANEL, false, undefined, "full").right).toBe(false);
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
    const opened = updatePanel({}, "one", { inlineOpen: true });
    const second = updatePanel(opened, "two", { popoverOpen: true });
    expect(panelFor(second, "one")).toEqual({ inlineOpen: true, popoverOpen: false });
    expect(panelFor(second, "two")).toEqual({ inlineOpen: false, popoverOpen: true });
    expect(panelFor(second, "three")).toBe(DEFAULT_PANEL);
    expect(updatePanel(second, "one", { inlineOpen: true })).toBe(second);
    expect(updatePanel(second, "two", { popoverOpen: false })).toEqual(opened);
    expect(updatePanel(opened, "one", { inlineOpen: false })).toEqual({});
    expect(updatePanel({}, "one", { inlineOpen: false })).toEqual({});
    expect(panelFor({}, "constructor")).toBe(DEFAULT_PANEL);
    expect(panelFor(updatePanel({}, "__proto__", { inlineOpen: true }), "__proto__").inlineOpen).toBe(true);
  });

  it("関連する会話を開いている間に移った先は、開いたまま始める。閉じたら、その会話だけ閉じたままにする", () => {
    expect(panelFor({}, "one", true)).toBe(OPENED_PANEL);
    expect(updatePanel({}, "one", { inlineOpen: true }, true)).toEqual({ one: OPENED_PANEL });
    const closed = updatePanel({}, "one", { inlineOpen: false }, true);
    expect(panelFor(closed, "one", true).inlineOpen).toBe(false);
    expect(panelFor(closed, "one").inlineOpen).toBe(false);
    expect(panelFor(closed, "two", true)).toBe(OPENED_PANEL);
    expect(updatePanel(closed, "one", { inlineOpen: false }, true)).toBe(closed);
  });
});
