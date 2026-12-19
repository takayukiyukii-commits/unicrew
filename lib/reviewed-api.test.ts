import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiIssue, invokeReviewed, isAudio, isReader, voiceService, type Route } from "./reviewed-api";
import { readShortUsage, shortApi, shortUsageKey } from "./short-text";
import { voiceWave } from "./voice/review";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("./tauri", async original => ({ ...await original<typeof import("./tauri")>(), isTauri: () => true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

beforeEach(() => { localStorage.clear(); invoke.mockReset(); });

describe("宛先と利用条件の確認", () => {
  it("初期状態と未知の値は外へ送らない", () => {
    expect(voiceService({})).toEqual({});
    for (const key of ["constructor", "toString", "__proto__", "", "claudeText", "unknown"]) {
      expect(isAudio(key)).toBe(false);
      expect(isReader(key)).toBe(false);
    }
    expect(voiceService({ voiceServices: { reader: "grokVoice", voice: "george" } })).toEqual({});
    expect(voiceService({ voiceServices: { input: "runner", reader: "routerVoice", voice: "sarah" }, voiceInput: "local" }))
      .toEqual({ reader: "routerVoice", voice: "sarah" });
  });
  it("文や設定の確認に失敗した回は本体も呼ばない", async () => {
    await expect(invokeReviewed("test", "toString" as Route, "abc")).rejects.toThrow("API_INVALID");
    await expect(shortApi("test", "claudeText", "\u202dtest", () => true)).rejects.toThrow("API_INVALID");
    await expect(shortApi("test", "openaiText", "見出し", () => false)).rejects.toThrow("API_CANCELLED");
    expect(invoke).not.toHaveBeenCalled();
    expect(readShortUsage()).toEqual([]);
  });
  it("確認した宛先と編集後の文章が一致し、利用量に文を残さない", async () => {
    invoke.mockResolvedValue({ text: "返事", input: 93, read: 52, write: 7, output: 8 });
    expect(await shortApi("test", "claudeText", "確認済み", () => true)).toEqual({ text: "返事", recorded: true });
    expect(invoke).toHaveBeenCalledWith("api_once", { id: "test", request: {
      body: "確認済み", route: "claudeText", model: "claude-haiku-5-5",
    } });
    expect(readShortUsage()).toMatchObject([{ provider: "claude", input: 93, output: 8 }]);
    expect(localStorage.getItem(shortUsageKey)).not.toMatch(/確認済み|返事|haiku/);
  });
  it("停止、失敗、結果の不明な相手へは再送しない", async () => {
    invoke.mockRejectedValueOnce(Error("API_CANCELLED")).mockResolvedValueOnce({ text: "音声なし" });
    await expect(invokeReviewed("x", "grokVoice", "読み上げ", "eve")).rejects.toThrow("API_CANCELLED");
    await expect(invokeReviewed("y", "routerVoice", "読み上げ", "sarah")).rejects.toThrow("API_UNCONFIRMED");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(apiIssue("private error")).toBe("paid.uncertain");
    expect(apiIssue(Error("KEY_UNAVAILABLE"))).toBe("paid.noKey");
  });
  it("録音に使える長さの上限を確認", () => {
    expect(() => voiceWave(new Float32Array(0))).toThrow("API_INVALID");
    expect(() => voiceWave(new Float32Array(300 * 16000 + 1))).toThrow("API_INVALID");
  });
});
