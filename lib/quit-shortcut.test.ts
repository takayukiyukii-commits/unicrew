import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DOUBLE_MS, HOLD_MS, makeQuitShortcutHandler, nativeRisks, quitMode, type QuitMode } from "./quit-shortcut";
import type { ShortcutSystem } from "./shortcuts";
import type { AppSettings } from "./types";
import { syncLiveSettings } from "./settings-store";
import { applyResets, plannedResets } from "./settings-registry";

beforeEach(() => { vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] }); });
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function keys(mode: QuitMode = "hold", system: ShortcutSystem = "pc") {
  const quit = vi.fn();
  const notify = vi.fn();
  const { handle, reset } = makeQuitShortcutHandler({ mode, system, quit, notify });
  function press(options: KeyboardEventInit = {}, type = "keydown") {
    const event = new KeyboardEvent(type, {
      key: "q", cancelable: true, ctrlKey: system === "pc", metaKey: system === "mac", ...options,
    });
    handle(event);
    return event.defaultPrevented;
  }
  return { quit, notify, reset, press, up: (key = "q") => press({ key }, "keyup") };
}

it("1回の短押しや取りこぼしたキーでは、時間が経っても終了しない", () => {
  const k = keys();
  expect(k.press()).toBe(true);
  expect(k.notify).toHaveBeenLastCalledWith("hold");
  vi.advanceTimersByTime(HOLD_MS - 1);
  k.up();
  vi.advanceTimersByTime(3000);
  k.press();
  vi.advanceTimersByTime(3000);
  k.up();
  expect(k.quit).not.toHaveBeenCalled();
  expect(k.notify).toHaveBeenLastCalledWith(null);
});

it("1.2秒間押し続ける。キーの反復がないときは実際に離すまで待つ", () => {
  const k = keys();
  k.press();
  vi.advanceTimersByTime(HOLD_MS);
  expect(k.quit).not.toHaveBeenCalled();
  k.up();
  expect(k.quit).toHaveBeenCalledTimes(1);
  k.up();
  k.press({ repeat: true });
  vi.advanceTimersByTime(3000);
  expect(k.quit).toHaveBeenCalledTimes(1);
});

it("Macでキーを離した知らせがなくても、長押しを確認後、遅い反復が止まるまで待つ", () => {
  const k = keys("hold", "mac");
  expect(k.press()).toBe(true);
  for (let i = 0; i < 3; i++) {
    vi.advanceTimersByTime(400);
    k.press({ repeat: true });
  }
  expect(k.notify).toHaveBeenLastCalledWith("ready");
  k.up("Meta");
  vi.advanceTimersByTime(799);
  expect(k.quit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(k.quit).toHaveBeenCalledTimes(1);
  k.up();
  expect(k.quit).toHaveBeenCalledTimes(1);
});

it("既定と2回押しは、半秒以内の別の押下だけで終了できる", () => {
  for (const mode of ["hold", "double-click"] as const) {
    const k = keys(mode);
    k.press();
    k.up();
    k.up("Control");
    expect(k.notify).toHaveBeenLastCalledWith("again");
    vi.advanceTimersByTime(DOUBLE_MS - 1);
    k.press({ key: "Control" });
    k.press({ key: "Q" });
    expect(k.quit).toHaveBeenCalledTimes(1);
    k.up();
    k.press();
    k.up();
    vi.advanceTimersByTime(DOUBLE_MS + 1);
    k.press();
    k.up();
    expect(k.quit).toHaveBeenCalledTimes(1);
  }
});

it("2回押しに設定した後は自動反復を数えない。1回押しは本人が選んだときだけ", () => {
  const two = keys("double-click");
  two.press();
  for (let i = 0; i < 10; i++) {
    vi.advanceTimersByTime(150);
    two.press({ repeat: true });
  }
  two.up();
  expect(two.quit).not.toHaveBeenCalled();
  const direct = keys("direct");
  direct.press();
  direct.press({ repeat: true });
  direct.up();
  expect(direct.quit).toHaveBeenCalledTimes(1);
  expect(quitMode("direct")).toBe("direct");
  expect(quitMode("double-click")).toBe("double-click");
  for (const value of ["", 0, false, true, "one", null, undefined]) expect(quitMode(value)).toBe("hold");
});

it("他のキー、変換中、別の修飾キー、フォーカス移動で取り消す", () => {
  const k = keys();
  for (const init of [{ shiftKey: true }, { isComposing: true }, { metaKey: true }, { ctrlKey: false }, { altKey: true }, { key: "c" }]) {
    k.press();
    k.up();
    expect(k.press(init)).toBe(false);
    k.press();
    k.up();
    k.reset();
  }
  k.press();
  vi.advanceTimersByTime(HOLD_MS);
  k.press({ repeat: true });
  k.reset();
  vi.advanceTimersByTime(4000);
  expect(k.quit).not.toHaveBeenCalled();
  expect(keys("hold", "mac").press({ ctrlKey: true, metaKey: false })).toBe(false);
});

it("端末からの確認内容は一覧と一致した項目だけを使い、読めない結果は成功扱いしない", () => {
  expect(nativeRisks(null)).toBeNull();
  expect(nativeRisks([])).toEqual([]);
  expect(nativeRisks(["agent", "terminal", "preview"])).toEqual(["agent", "terminal", "preview"]);
  for (const value of [undefined, false, "", ["other"], ["preview", "preview"], [{ agent: true }]]) {
    expect(() => nativeRisks(value)).toThrow("QUIT_UNKNOWN");
  }
});

it("終了キーの設定だけを別窓でも反映する。×後の常駐は個別の設定として保つ", () => {
  const initial: AppSettings = { authMode: "subscription", showActivity: false, trayResident: true };
  const changed = syncLiveSettings(initial, { ...initial, trayResident: false, confirmQuit: "double-click" });
  expect(changed.confirmQuit).toBe("double-click");
  expect(changed.trayResident).toBe(true);
  const rows = plannedResets(changed, "general").filter((row) => row.id === "confirmQuit");
  expect(rows).toHaveLength(1);
  expect(applyResets(changed, rows)).toEqual(initial);
});
