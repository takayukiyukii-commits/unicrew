import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { instructions, isWriter, noteShortUsage, readShortUsage, shortText, shortUsageKey, validPrompt,
  writerCatalog, writerFor, writerLabel, type ShortWriter } from "./short-text";
import { applyResets, plannedResets } from "./settings-registry";
import { syncLiveSettings } from "./settings-store";
import { readDeviceUsage } from "./office/store";
import type { AppSettings } from "./types";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const shared: ShortWriter = { provider: "codex", model: "gpt-6.3-astra", effort: "persistent" };
const local: ShortWriter = { provider: "claude", model: "claude-haiku-5-5", effort: "low" };
const prefs = "unicrew.settings.v2";
const base = { authMode: "subscription" } as AppSettings;
const request = "ローカル検査だけの原稿";
const id = "1234567890ab";
const result = { input: 7, output: 4, read: 2, write: 1, usd: 0.01, text: "保存しない返答" };

beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });
afterEach(() => vi.restoreAllMocks());

describe("短文の設定と記録", () => {
  it("既定はオフ、用途ごとのオフ、指定、共通に戻すを区別する", () => {
    const all = { ...base, shortWriter: shared };
    for (const task of ["title", "branch", "commit"] as const) {
      expect(writerFor(base, task)).toBeNull();
      expect(writerFor(all, task)).toEqual(shared);
      expect(writerFor({ ...all, authMode: "apikey" }, task)).toBeNull();
      expect(writerFor({ ...all, titleWriter: false, changeWriter: local }, task)).toEqual(task === "title" ? null : local);
      expect(writerFor({ ...all, titleWriter: local, changeWriter: false }, task)).toEqual(task === "title" ? local : null);
    }
    expect(writerFor({ ...all, titleWriter: "wrong" } as unknown as AppSettings, "title")).toBeNull();
    expect(writerLabel(shared)).toBe("GPT-6.3 Astra · Persistent");
  });
  it("用途別の初期化はほかの指定に影響せず、保存済みの文を別窓の古い値で置き換えない", () => {
    const updated = { ...base, shortWriter: shared, titleWriter: local, changeWriter: false as const, threadTitleInstructions: "短く" };
    expect(syncLiveSettings(base, updated)).toEqual(updated);
    const reset = applyResets(updated, plannedResets(updated, "conversation"));
    expect(reset.threadTitleInstructions).toBeUndefined();
    expect(reset.titleWriter).toBeUndefined();
    expect(writerFor(reset, "title")).toEqual(shared);
    expect(writerFor(reset, "commit")).toBeNull();
  });
  it("別名・追加モデル・低い版・対応外の組み合わせを候補に出さない", () => {
    for (const wrong of [{ ...local, model: "haiku" }, { ...local, model: "custom:abc" }, { ...local, effort: "persistent" },
      { ...shared, model: "codex-default" }, { ...shared, provider: "claude" }, { ...shared, extra: "cmd" }, []]) {
      expect(isWriter(wrong)).toBe(false);
    }
    for (const [writer, version] of [[local, "2.1.346"], [shared, "0.177.3"]] as const) {
      const models = [{ id: writer.model, efforts: [] }];
      expect(writerCatalog(writer.provider, { version, models })).toEqual(models);
      for (const v of ["0.177.2", "bad", version + "-beta"]) expect(writerCatalog(writer.provider, { version: v, models })).toEqual([]);
    }
  });
  it("長過ぎる文、見えない文字や空の送信を断る", () => {
    expect(instructions("a".repeat(801))).toBeNull();
    expect(instructions("短く\u200b")).toBeNull();
    expect(instructions(" 2 行\n  ")).toBe("2 行");
    for (const s of ["", "   ", "あ".repeat(16385), "a\0b", "ab\u202d", "ab\udc01"]) expect(validPrompt(s)).toBe(false);
    expect(validPrompt("あ".repeat(16384))).toBe(true);
  });
  it("送信直前に保存内容と取り消しを再確認し、送った原文も結果も履歴に残さない", async () => {
    localStorage.setItem(prefs, JSON.stringify({ ...base, shortWriter: shared }));
    const controller = new AbortController();
    controller.abort();
    await expect(shortText(id, shared, request, "title", controller.signal)).rejects.toThrow("SHORT_CANCEL");
    await expect(shortText(id, local, request, "branch")).rejects.toThrow("SHORT_CHANGED");
    await expect(shortText(id, shared, "\u200B", "commit")).rejects.toThrow("SHORT_INVALID");
    expect(invoke).not.toHaveBeenCalled();
    vi.mocked(invoke).mockResolvedValueOnce(result);
    await expect(shortText(id, shared, request, "title")).resolves.toEqual({ text: result.text, recorded: true });
    expect(invoke).toHaveBeenCalledWith("short_text", { request: { id, ...shared, prompt: request } });
    const raw = localStorage.getItem(shortUsageKey)!;
    expect(raw).not.toContain(request);
    expect(raw).not.toContain(result.text);
    expect(readDeviceUsage()?.rows).toEqual([expect.objectContaining({ input: 7, output: 4, cache: { read: 2, write: 1 } })]);
  });
  it("壊れた内訳や容量不足で直前の記録を消さない", () => {
    for (const bad of ["{}", "bad", '[{"at":10,"input":-1,"output":1,"provider":"codex"}]']) {
      localStorage.setItem(shortUsageKey, bad);
      expect(readShortUsage()).toBeNull();
      expect(readDeviceUsage()?.incomplete).toBe(true);
      expect(noteShortUsage(local, result, 1)).toBe(false);
      expect(localStorage.getItem(shortUsageKey)).toBe(bad);
    }
    localStorage.clear();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota"); });
    expect(noteShortUsage(local, result, 1)).toBe(false);
  });
});
