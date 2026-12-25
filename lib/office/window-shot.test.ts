import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { captureError, captureWindow, cropBetween, cropFile, fitShot } from "./window-shot";
import { checkBindings, defaultBindings, matchShortcut } from "../shortcuts";
import { applyResets, plannedResets } from "../settings-registry";
import { searchSettings } from "../settings-search";
import { saveChanges, syncLiveSettings } from "../settings-store";
import { loadSettings } from "../storage";

beforeEach(() => localStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("撮影と音は既定で無効。検索・変更・一括初期化で個人の辞書はそのまま", () => {
  const before = loadSettings();
  expect(before.windowCapture).toBeFalsy();
  expect(before.windowCaptureSound).toBeFalsy();
  expect(before.windowCaptureMotion).toBeFalsy();
  expect(before.windowCaptureFlash).toBeFalsy();
  for (const q of ["スクショ", "窓", "Ctrl+Shift+E", "window capture", "Screenshot", "crop"]) {
    expect(searchSettings(q, (item) => [item.id]).map((r) => r.def.id)).toContain("windowCapture");
  }
  const saved = { ...before, windowCapture: true, windowCaptureSound: true, windowCaptureTone:"pop" as const, windowCaptureFlash:true, windowCaptureMotion:true, voiceDictionary: [{ from: "a", to: "A" }] };
  expect(saveChanges(before, saved).ok).toBe(true);
  expect(loadSettings()).toEqual(saved);
  expect(applyResets(saved, plannedResets(saved, "capture"))).toEqual({ ...before, voiceDictionary: saved.voiceDictionary });
});

it("別の窓で撮影を止めたら反映し、今の接続は変えない", () => {
  const before = { ...loadSettings(), windowCapture: true, windowCaptureSound: true, authMode: "subscription" as const };
  expect(syncLiveSettings(before, { ...before })).toBe(before);
  const disabled = syncLiveSettings(before, { ...loadSettings(), authMode: "apikey", usageSpent: true });
  expect(disabled.windowCapture).toBeUndefined();
  expect(disabled.windowCaptureSound).toBeUndefined();
  expect(disabled.authMode).toBe("subscription");
  expect(disabled.usageSpent).toBe(true);
});

it("会話の入力専用。従来の割り当てと端末の操作を奪わない", () => {
  const bindings = defaultBindings("pc");
  expect(checkBindings(bindings, "pc")).toBeNull();
  const key = { ctrlKey: true, shiftKey: true, key: "E" } as KeyboardEvent;
  expect(matchShortcut(bindings, key, "office", "pc")).toBe("capture");
  expect(matchShortcut(bindings, key, "terminal", "pc")).toBeUndefined();
  expect(checkBindings([{ action: "capture", key: "Ctrl+Shift+E", when: "all" }], "pc")?.reason).toBe("reserved");
  expect(checkBindings([...bindings, { action: "dictation", key: "Ctrl+Shift+E", when: "office" }], "pc")?.reason).toBe("conflict");
});

it("大きい窓だけを縮め、向きと縦横比を保つ", () => {
  expect(fitShot({ width: 1200, height: 768 })).toEqual({ width: 1200, height: 768 });
  expect(fitShot({ width: 3840, height: 2160 })).toEqual({ width: 2000, height: 1125 });
  expect(fitShot({ width: 1, height: 4096 })).toEqual({ width: 1, height: 2000 });
  for (const n of [0, -1, NaN, 0.2, Infinity]) expect(() => fitShot({ width: n, height: 10 })).toThrow("frame");
});

it("右下から引いても指定の外側は含めない。空や範囲外なら画像を作らない", async () => {
  const size = { width: 100, height: 50 };
  const a = { x: 99.9, y: 180 };
  const b = { x: -80, y: 1.2 };
  for (const area of [cropBetween(size, a, b), cropBetween(size, b, a)]) {
    expect(area).toEqual({ x: 0, y: 2, width: 99, height: 48 });
  }
  expect(cropBetween(size, a, a)).toBeNull();
  expect(cropBetween(size, { x: 1, y: NaN }, b)).toBeNull();
  for (const x of [-1, 0.2, 3, Infinity]) {
    await expect(cropFile(size as HTMLCanvasElement, { ...size, x, y: 0 }, 1)).rejects.toThrow("frame");
  }
});

function media(surface: string | undefined, audio = false) {
  const track = Object.assign(new EventTarget(), {
    stop: vi.fn(), readyState: "live", enabled: true, getSettings: () => ({ displaySurface: surface }),
  });
  const sound = { stop: vi.fn() };
  const stream = { getVideoTracks: () => [track], getTracks: () => audio ? [track, sound] : [track] };
  const getDisplayMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia } });
  return { getDisplayMedia, track, sound };
}

it.each(["browser", "monitor", undefined, ""])("窓以外（%s）は読み取らず、共有も止める", async (surface) => {
  const { getDisplayMedia, track } = media(surface);
  await expect(captureWindow(new AbortController().signal)).rejects.toThrow("surface");
  expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({
    video: { displaySurface: "window" }, audio: false, surfaceSwitching: "exclude", monitorTypeSurfaces: "exclude",
  }));
  expect(track.stop).toHaveBeenCalledOnce();
});

it("音声が混じっても、宛先変更の直後に許可が下りても全て停止", async () => {
  const { track, sound } = media("window", true);
  await expect(captureWindow(new AbortController().signal)).rejects.toThrow("surface");
  expect(track.stop).toHaveBeenCalledOnce();
  expect(sound.stop).toHaveBeenCalledOnce();
  const late = media("window");
  const controller = new AbortController();
  const pending = captureWindow(controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(late.track.stop).toHaveBeenCalledOnce();
  await expect(captureWindow(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(late.getDisplayMedia).toHaveBeenCalledOnce();
});

it("1枚目を待つ間に共有が終わっても停止し、機器や窓の名前はエラーに含めない", async () => {
  const { track } = media("window");
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const frame = captureWindow(new AbortController().signal);
  await Promise.resolve();
  track.dispatchEvent(new Event("ended"));
  await expect(frame).rejects.toThrow("frame");
  expect(track.stop).toHaveBeenCalledOnce();
  expect(captureError(Error("PRIVATE WINDOW TITLE"))).toBe("capture.failed");
  expect(captureError(new DOMException("private", "NotAllowedError"))).toBe("capture.canceled");
  vi.stubGlobal("navigator", {});
  await expect(captureWindow(new AbortController().signal)).rejects.toThrow("unavailable");
});
