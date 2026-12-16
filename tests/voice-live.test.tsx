import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveState, LiveText } from "@/lib/voice/live";

const h = vi.hoisted(() => ({
  transcribeLocal: vi.fn(), startLive: vi.fn(), finish: vi.fn(), push: vi.fn(),
  inventory: { whisper: true, ffmpeg: true, models: [{ model: "base", bytes: 1, present: true, canDownload: false }] },
}));
vi.mock("@/lib/voice/native", () => ({ voiceInventory: async () => h.inventory, transcribeLocal: h.transcribeLocal }));
vi.mock("@/lib/voice/live", () => ({ startLive: h.startLive }));
vi.mock("@/lib/voice/microphones", () => ({ microphoneId: async () => undefined }));

import { VoiceDialog, type SpeechTarget } from "@/components/VoiceDialog";
import { setLocale } from "@/lib/i18n";
import { SETTINGS_KEY } from "@/lib/storage";
import type { AppSettings } from "@/lib/types";
import { encodeChunks } from "@/lib/voice/capture";

type Port = { onmessage?: (e: { data: unknown }) => void; postMessage: (data: string) => void; close: () => void };
let port: Port;
let root: Root;
let live: { signal: AbortSignal; onText: (t: LiveText) => void; onState: (s: LiveState) => void };
const setDraft = vi.fn();
const close = vi.fn();
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
const mic = (data: unknown) => act(async () => port.onmessage?.({ data }));
const chunk = (value: number, size = 1_600) => new Float32Array(size).fill(value);
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const press = (label: string) => act(async () => {
  [...document.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
});

async function open(settings: Partial<AppSettings> = {}) {
  const all = { voiceInput: "local", voiceSilence: false, ...settings } as AppSettings;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(all));
  const element = $("#box") as HTMLTextAreaElement;
  element.getClientRects = () => [{}] as unknown as DOMRectList;
  const target: SpeechTarget = { element, before: { value: "", start: 0, end: 0 }, settings: all };
  await act(async () => root.render(<VoiceDialog target={target} setDraft={setDraft} close={close} />));
  await settle();
  expect($("[data-voice-dialog]")!.dataset.voiceDialog).toBe("recording");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_UNICREW_VOICE_PROCESSOR", "dummy");
  setLocale("ja");
  HTMLDialogElement.prototype.showModal = () => {};
  HTMLDialogElement.prototype.close = () => {};
  // 試験では本物のマイクを使わない。届いた音は mic() で渡す
  const track = { stop: () => {}, addEventListener: () => {} };
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }),
  } });
  vi.stubGlobal("AudioContext", class {
    state = "running";
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} });
  });
  vi.stubGlobal("AudioWorkletNode", class {
    port = port = { postMessage: (data) => { if (data === "stop") queueMicrotask(() => port.onmessage?.({ data: "stopped" })); }, close: () => {} };
    connect = () => {};
    disconnect = () => {};
  });
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  h.startLive.mockImplementation((options) => { live = options; options.onState("loading"); return { push: h.push, finish: h.finish }; });
  h.finish.mockResolvedValue("今日は晴れです");
  h.transcribeLocal.mockResolvedValue("今までの変換");
  document.body.innerHTML = `<textarea id="box"></textarea><div id="app"></div>`;
  root = createRoot($("#app")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  localStorage.clear();
});

const stopText = "録音停止して書き起こす";
const box = () => $("[data-voice-dialog] textarea") as HTMLTextAreaElement | null;

it("話している間は目安の文字だけを出し、下書きには確かめた全体の文字だけを入れる", async () => {
  await open();
  expect(document.body.textContent).toContain("文字を出す準備をしています"); // まだ何も届いていない
  await act(async () => { live.onState("on"); live.onText({ fixed: "今日は", tentative: "雨" }); });
  expect($("[data-testid=voice-live]")!.textContent).toBe("今日は雨");
  expect($("[data-testid=voice-live]")!.closest("[aria-live],[role=status]")).toBeNull();
  expect(document.body.textContent).not.toContain("準備をしています");
  expect(setDraft).not.toHaveBeenCalled();
  for (const c of [chunk(0.2), chunk(0.1), chunk(-0.3, 900)]) await mic(c);
  await press(stopText);
  await settle();
  // 途中で渡した音を全部つなぐと、止めた後の全体と同じ
  expect(h.finish).toHaveBeenCalledWith(encodeChunks(h.push.mock.calls.map(([c]) => c as Float32Array)));
  expect(h.push).toHaveBeenCalledTimes(3);
  expect(h.transcribeLocal).not.toHaveBeenCalled();
  expect(box()!.value).toBe("今日は晴れです");
  expect(setDraft).not.toHaveBeenCalled();
  await press("入力欄に入れる");
  expect(setDraft.mock.calls).toEqual([["今日は晴れです"]]);
});

it("途中の文字が使えなくても録音は続き、今までの変換で文字になる", async () => {
  h.finish.mockResolvedValue(null);
  h.push.mockImplementation(() => { throw Error("x"); });
  await open();
  await act(async () => live.onState("off"));
  expect(document.body.textContent).toContain("途中の表示は使えません");
  await mic(chunk(0.2, 8_000));
  await press(stopText);
  await settle();
  expect(h.transcribeLocal).toHaveBeenCalledTimes(1);
  expect(h.transcribeLocal.mock.calls[0][2]).toBe(h.finish.mock.calls[0][0]);
  expect(box()!.value).toBe("今までの変換");
});

it("取り消したら、やり直しの変換をしない", async () => {
  h.finish.mockImplementation(async () => { live.signal.throwIfAborted(); return new Promise((_, no) => live.signal.addEventListener("abort", () => no(Error("canceled")))); });
  await open();
  await mic(chunk(0.2, 8_000));
  await press(stopText);
  await press("キャンセル");
  await settle();
  expect(close).toHaveBeenCalled();
  expect(h.transcribeLocal).not.toHaveBeenCalled();
});

it("録音に失敗したら、文字にする裏方も止める", async () => {
  await open();
  await mic(chunk(0, 8_000)); // 声が無い
  await press(stopText);
  await settle();
  expect($("[data-voice-dialog]")!.dataset.voiceDialog).toBe("error");
  expect(live.signal.aborted).toBe(true);
  expect(h.transcribeLocal).not.toHaveBeenCalled();
});

it("オフにした人には、途中の文字を出さない", async () => {
  await open({ voiceLive: false });
  await mic(chunk(0.2, 8_000));
  await press(stopText);
  await settle();
  expect(h.startLive).not.toHaveBeenCalled();
  expect(box()!.value).toBe("今までの変換");
});
