import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MicrophoneTest } from "@/components/MicrophoneTest";
import { setLocale } from "@/lib/i18n";

const stream = () => {
  const track = Object.assign(new EventTarget(), { stop: vi.fn(), readyState: "live" });
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
};

const getUserMedia = vi.fn();
const close = vi.fn().mockResolvedValue(undefined);
let level: number;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const button = () => host.querySelector("button")!;
const press = () => act(async () => { button().click(); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("AudioContext", class {
    state = "running";
    close = close;
    createAnalyser() { return { fftSize: 0, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(level) }; }
    createMediaStreamSource() { return { connect: vi.fn() }; }
  });
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
  level = 0;
  host = document.createElement("div");
  root = createRoot(host);
  setLocale("ja");
  act(() => root.render(<MicrophoneTest />));
});

afterEach(() => {
  act(() => root.unmount());
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.unstubAllGlobals();
  vi.useRealTimers();
  getUserMedia.mockReset();
  close.mockClear();
});

it.each([0, .15])("音量 %d を表示し、10秒経ったらマイクを解放する", async (volume) => {
  const input = stream();
  getUserMedia.mockResolvedValueOnce(input);
  expect(getUserMedia).not.toHaveBeenCalled();
  level = volume;
  await press();
  expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
  act(() => vi.advanceTimersByTime(9900));
  expect(host.querySelector("meter")?.value).toBe(volume * 500);
  expect(input.track.stop).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(100));
  expect(host.textContent).toContain(volume === 0 ? "音が小さい" : "音が入りました");
  expect(input.track.stop).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("中止した許可待ちに遅れて応答しても、新しいテストに混ぜない", async () => {
  const old = stream(), now = stream();
  let permit!: (s: typeof old) => void;
  getUserMedia.mockReturnValueOnce(new Promise((resolve) => { permit = resolve; })).mockResolvedValueOnce(now);
  await press();
  await press();
  await press();
  await act(async () => { permit(old); });
  expect(old.track.stop).toHaveBeenCalledTimes(1);
  expect(now.track.stop).not.toHaveBeenCalled();
  act(() => window.dispatchEvent(new Event("pagehide")));
  expect(now.track.stop).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("許可が下りない、入力が途切れる、設定を閉じる場合も動かし続けない", async () => {
  const first = stream(), next = stream();
  getUserMedia.mockRejectedValueOnce(new Error("denied")).mockResolvedValueOnce(first).mockResolvedValueOnce(next);
  await press();
  expect(host.textContent).toContain("使用許可");
  await press();
  act(() => first.track.dispatchEvent(new Event("ended")));
  expect(first.track.stop).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("測れません");
  await press();
  act(() => root.render(null));
  expect(next.track.stop).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
