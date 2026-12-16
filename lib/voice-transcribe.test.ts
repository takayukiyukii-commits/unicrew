import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "./types";

const h = vi.hoisted(() => ({
  settings: {} as Partial<AppSettings>,
  transcribeAudio: vi.fn(), writeTextFile: vi.fn(), fsRename: vi.fn(), getOpenAiApiKey: vi.fn(),
  voiceInventory: vi.fn(), transcribeLocal: vi.fn(),
}));
vi.mock("@/lib/tauri", async (original) => ({
  ...(await original<typeof import("@/lib/tauri")>()),
  isTauri: () => true, pathExists: async () => true, readTextFile: async () => String(Date.now()),
  fsRename: h.fsRename, writeTextFile: h.writeTextFile, getOpenAiApiKey: h.getOpenAiApiKey, transcribeAudio: h.transcribeAudio,
}));
vi.mock("@/lib/storage", () => ({ loadSettings: () => h.settings }));
vi.mock("@/lib/voice/native", () => ({ voiceInventory: h.voiceInventory, transcribeLocal: h.transcribeLocal }));

import { findVoiceEngine, splitSpeech, transcribeVoice } from "./voice-transcribe";

const RATE = 16_000;
const blob = { arrayBuffer: async () => new ArrayBuffer(8), type: "audio/webm" } as unknown as Blob;
const ready = { whisper: true, ffmpeg: true, models: [{ model: "base", bytes: 1, present: true, canDownload: false }] };
const outside = () => [h.transcribeAudio, h.writeTextFile, h.fsRename, h.getOpenAiApiKey].reduce((n, f) => n + f.mock.calls.length, 0);
let sound: Float32Array;

beforeEach(() => {
  h.settings = { voiceInput: "local", voiceLanguage: "ja" };
  h.voiceInventory.mockResolvedValue(ready);
  h.getOpenAiApiKey.mockResolvedValue("dummy");
  sound = new Float32Array(RATE * 2).fill(0.2);
  vi.stubGlobal("OfflineAudioContext", class {
    async decodeAudioData() { return { numberOfChannels: 1, getChannelData: () => sound }; }
  });
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("押して話す：この端末で文字にする人の声は外へ送らない", () => {
  it("準備ができていればこの端末の中で文字にする", async () => {
    expect(await findVoiceEngine()).toEqual({ kind: "local" });
    h.transcribeLocal.mockResolvedValue("こんにちは");
    expect(await transcribeVoice({ kind: "local" }, blob, 2)).toBe("こんにちは");
    expect(outside()).toBe(0);
  });

  it("準備ができていなくても、ランナーや鍵に切り替えない", async () => {
    h.voiceInventory.mockResolvedValue({ ...ready, models: [] });
    expect(await findVoiceEngine()).toEqual({ kind: "none", local: true });
    await expect(transcribeVoice({ kind: "own" }, blob, 2)).rejects.toMatchObject({ code: "no_local" });
    expect(outside()).toBe(0);
  });

  it("手段を覚えたあとに端末内へ変えても、覚えていた手段へは送らない", async () => {
    h.transcribeLocal.mockResolvedValue("はい");
    expect(await transcribeVoice({ kind: "runner", dir: "D:/x" }, blob, 2)).toBe("はい");
    expect(outside()).toBe(0);
  });

  it("端末内の失敗は、画面の文の鍵で返す", async () => {
    h.transcribeLocal.mockRejectedValue("busy");
    await expect(transcribeVoice({ kind: "local" }, blob, 2)).rejects.toMatchObject({ code: "local", message: "voice.error.busy" });
  });

  it("60秒を超える録音は区切って全部を文字にし、声の無い区切りは飛ばす", async () => {
    sound = new Float32Array(RATE * 130).fill(0.2);
    sound.fill(0, RATE * 50, RATE * 51); // 息つぎ
    h.transcribeLocal.mockResolvedValueOnce("一").mockResolvedValueOnce("二").mockResolvedValueOnce("三");
    expect(await transcribeVoice({ kind: "local" }, blob, 130)).toBe("一二三");
    sound = new Float32Array(RATE * 2);
    expect(await transcribeVoice({ kind: "local" }, blob, 2)).toBe("");
    expect(h.transcribeLocal).toHaveBeenCalledTimes(3);
  });
});

describe("長い録音の区切り", () => {
  it("静かな所で切り、合わせると元の長さになる", () => {
    const rate = 100;
    const samples = new Float32Array(rate * 100).fill(0.5);
    samples.fill(0, rate * 50, rate * 51);
    const parts = splitSpeech(samples, rate, 60);
    expect(parts.reduce((n, p) => n + p.length, 0)).toBe(samples.length);
    expect(parts.every((p) => p.length <= rate * 60)).toBe(true);
    expect(parts[0].length).toBeGreaterThanOrEqual(rate * 50);
    expect(parts[0].length).toBeLessThanOrEqual(rate * 51);
  });
});

it("端末内を選んでいない人は、これまでどおり自分の鍵を使える", async () => {
  h.settings = {};
  h.transcribeAudio.mockResolvedValue("hello");
  expect(await transcribeVoice({ kind: "own" }, blob, 2)).toBe("hello");
  expect(h.transcribeLocal).not.toHaveBeenCalled();
});
