import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as NodeBlob } from "node:buffer";
import type { AppSettings } from "./types";

const h = vi.hoisted(() => ({
  settings: {} as Partial<AppSettings>,
  invoke: vi.fn(), readTextFile: vi.fn(), writeTextFile: vi.fn(), fsRename: vi.fn(), getOpenAiApiKeyState: vi.fn(),
  voiceInventory: vi.fn(), transcribeLocal: vi.fn(),
}));
vi.mock("@/lib/tauri", async (original) => ({
  ...(await original<typeof import("@/lib/tauri")>()),
  isTauri: () => true, pathExists: async () => true, readTextFile: h.readTextFile,
  fsRename: h.fsRename, writeTextFile: h.writeTextFile, getOpenAiApiKeyState: h.getOpenAiApiKeyState,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/lib/storage", () => ({ loadSettings: () => h.settings }));
vi.mock("@/lib/voice/native", () => ({ voiceInventory: h.voiceInventory, transcribeLocal: h.transcribeLocal }));

import { findVoiceEngine, splitSpeech, transcribeVoice } from "./voice-transcribe";

const RATE = 16_000;
const blob = { arrayBuffer: async () => new ArrayBuffer(8), type: "audio/webm" } as unknown as Blob;
const ready = { whisper: true, ffmpeg: true, models: [{ model: "base", bytes: 1, present: true, canDownload: false }] };
const outside = () => [h.invoke, h.writeTextFile, h.fsRename, h.getOpenAiApiKeyState].reduce((n, f) => n + f.mock.calls.length, 0);
let sound: Float32Array;

beforeEach(() => {
  vi.stubGlobal("Blob", NodeBlob);
  h.writeTextFile.mockResolvedValue(undefined);
  h.readTextFile.mockImplementation(async (p: string) => p.endsWith(".alive") ? String(Date.now()) :
    JSON.stringify({ ok: false, status: 403, error: "denied" }));
  h.settings = { voiceInput: "local", voiceLanguage: "ja" };
  h.voiceInventory.mockResolvedValue(ready);
  h.getOpenAiApiKeyState.mockResolvedValue("dummy");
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
    await expect(transcribeVoice({ kind: "cloud", route: "openaiAudio" }, blob, 2)).rejects.toMatchObject({ code: "no_local" });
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
describe("外部で文字にする", () => {
  it("鍵とランナーがあっても初期状態ではどこにも送らない", async () => {
    h.settings = {};
    expect(await findVoiceEngine()).toEqual({ kind: "none" });
    expect(h.readTextFile).not.toHaveBeenCalled();
    expect(outside()).toBe(0);
  });
  it("確認の省略、取り消し、確認中の宛先変更はすべて送信しない", async () => {
    h.settings = { voiceServices: { input: "openaiAudio" } };
    const engine = await findVoiceEngine();
    expect(engine).toEqual({ kind: "cloud", route: "openaiAudio" });
    await expect(transcribeVoice(engine, blob, 2)).rejects.toMatchObject({ code: "cancelled" });
    await expect(transcribeVoice(engine, blob, 2, async () => false)).rejects.toMatchObject({ code: "cancelled" });
    await expect(transcribeVoice(engine, blob, 2, async () => {
      h.settings = { voiceServices: { input: "runner" } };
      return true;
    })).rejects.toMatchObject({ code: "cancelled" });
    await expect(transcribeVoice({ kind: "local" }, blob, 2, async () => true)).rejects.toMatchObject({ code: "cancelled" });
    expect(outside()).toBe(0);
  });
  it("聞き直したWAVだけを選んだ宛先へ1回送る", async () => {
    h.settings = { voiceServices: { input: "routerScribe" } };
    h.invoke.mockResolvedValueOnce({ text: " hello " });
    let checked = "";
    const text = await transcribeVoice(await findVoiceEngine(), blob, 2, async (request) => {
      expect(request.route).toBe("routerScribe");
      expect(request.blob.type).toBe("audio/wav");
      const bytes = Buffer.from(await request.blob.arrayBuffer());
      expect(bytes.readUInt32LE(24)).toBe(16000);
      expect(bytes.length).toBe(44 + sound.length * 2);
      checked = bytes.toString("base64");
      return true;
    });
    expect(text).toBe("hello");
    expect(h.invoke).toHaveBeenCalledWith("api_once", { id: expect.any(String), request: {
      body: checked, route: "routerScribe", model: "elevenlabs/scribe-v2",
    } });
    expect(outside()).toBe(1);
  });
  it.each([true,false])("RUNner の期限切れ後、録音の消去の成否を区別し再送しない %s", async (failed) => {
    vi.useFakeTimers();
    try {
      h.settings = { voiceServices: { input: "runner" } };
      h.readTextFile.mockImplementation(async (file: string) => file.endsWith(".alive") ? String(Date.now()) : "");
      h.writeTextFile.mockImplementation(async (_file: string, body: string) => {
        if (body === "" && failed) throw new Error("消去不可");
      });
      const work = transcribeVoice(await findVoiceEngine(),blob,2,async()=>true);
      const check = expect(work).rejects.toMatchObject(failed
        ? {code:"cloud",message:"paid.cleanupFailed"} : {code:"runner_off"});
      await vi.advanceTimersByTimeAsync(180_300);
      await check;
      expect(h.fsRename).toHaveBeenCalledOnce();
      expect(h.writeTextFile).toHaveBeenCalledTimes(2);
      expect(h.writeTextFile.mock.calls[1][1]).toBe("");
      expect(h.getOpenAiApiKeyState).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("RUNner の上限に達しても個人の鍵を使わない", async () => {
    h.settings = { voiceServices: { input: "runner" } };
    const engine = await findVoiceEngine();
    expect(engine.kind).toBe("runner");
    await expect(transcribeVoice(engine, blob, 2, async () => true)).rejects.toMatchObject({ message: "paid.runnerFailed" });
    expect(h.fsRename).toHaveBeenCalledOnce();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.getOpenAiApiKeyState).not.toHaveBeenCalled();
  });
  it("RUNner に渡す直前に設定が変わったら書きかけの録音を空にする", async () => {
    h.settings = { voiceServices: { input: "runner" } };
    h.writeTextFile.mockImplementationOnce(async () => { h.settings = {}; });
    await expect(transcribeVoice(await findVoiceEngine(), blob, 2, async () => true)).rejects.toMatchObject({ code: "cancelled" });
    expect(h.writeTextFile.mock.calls[1]).toEqual([h.writeTextFile.mock.calls[0][0], ""]);
    expect(h.fsRename).not.toHaveBeenCalled();
  });
});
