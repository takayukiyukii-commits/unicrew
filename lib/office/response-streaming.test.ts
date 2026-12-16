import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeParagraphPreview } from "./response-streaming";
import { commonChoice, parseProjectChanges, projectPatch } from "../project-preferences";
import { syncLiveSettings } from "../settings-store";
import { applyResets, plannedResets } from "../settings-registry";
import type { AppSettings } from "../types";

describe("段落ごとの返事", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
  it("完成した段落を最短400ミリ秒おきに表示し、800ミリ秒の休止で書きかけの行も見せる", () => {
    const view = makeParagraphPreview();
    const notify = vi.fn();
    const stop = view.subscribe(notify);
    view.receive("前半\n\n後");
    expect(view.snapshot()).toBe("前半\n\n");
    vi.advanceTimersByTime(180);
    view.receive("前半\n\n後半\n\n途中");
    vi.advanceTimersByTime(219);
    expect(notify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(view.snapshot()).toBe("前半\n\n後半\n\n");
    vi.advanceTimersByTime(579);
    expect(notify).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(view.snapshot()).toBe("前半\n\n後半\n\n途中");
    view.receive("前半\n\n後半\n\n途中から");
    vi.advanceTimersByTime(410);
    expect(view.snapshot()).toBe("前半\n\n後半\n\n途中");
    stop();
    vi.advanceTimersByTime(1000);
    expect(view.snapshot()).toBe("");
    expect(notify).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([
    ["先頭\n\n次", "先頭\n\n"],
    ["先頭\r\n \t\r\n文", "先頭\r\n \t\r\n"],
    ["# まとめ\n\n未確定", ""],
    ["# まとめ\n\n文章\n\n次", "# まとめ\n\n文章\n\n"],
    ["**Note**\n\n- one", ""],
    ["要約\n# 次\n", "要約\n"],
    ["一\n- 二", "一\n"],
    ["- 一\n2. ", ""],
    ["- 一\n2. 二", "- 一\n"],
    ["```ts\ncode\n\nline", ""],
    ["```ts\ncode\n\nline\n```\n次", "```ts\ncode\n\nline\n```\n"],
    ["1. - ~~~\n      line 1\n\n      line 2\n", ""],
    ["```test``` text\n\nlast", "```test``` text\n\n"],
  ])("見出し、箇条書き、囲みの途中で切らない %j", (input, expected) => {
    const view = makeParagraphPreview();
    view.receive(input);
    expect(view.snapshot()).toBe(expected);
  });
  it("CRLF が2回に分かれて届いても空行として数えない。書き換えと道具使用時に古い文を消す", () => {
    const view = makeParagraphPreview();
    view.receive("行末\r");
    view.receive("行末\r\n本文\r");
    expect(view.snapshot()).toBe("");
    view.receive("行末\r\n本文\r\n\r\n次");
    expect(view.snapshot()).toBe("行末\r\n本文\r\n\r\n");
    view.receive("書き直し");
    expect(view.snapshot()).toBe("");
    vi.advanceTimersByTime(790);
    view.receive("");
    vi.advanceTimersByTime(1000);
    expect(view.snapshot()).toBe("");
    view.receive("新しい返事\n\n");
    expect(view.snapshot()).toBe("新しい返事\n\n");
  });
  it.each([["[", "[依頼:s1]]\n送信先だけに渡す文\n\n"], ["［", "［確認：最終版］］\n\n未確定の内容"]])(
    "合図がちぎれて休止しても本文に漏らさない %s", (open, rest) => {
      const view = makeParagraphPreview();
      view.receive("回答\n\n" + open);
      vi.advanceTimersByTime(1000);
      expect(view.snapshot()).toBe("回答\n\n");
      view.receive("回答\n\n" + open + rest);
      vi.advanceTimersByTime(1000);
      expect(view.snapshot()).toBe("回答\n\n");
    });
  it("全体は段落が既定で、プロジェクトからは両方向に変更できる", () => {
    const base = {} as AppSettings;
    const full = { ...base, responseStreamingMode: "turn" as const };
    expect(commonChoice(base, "responseStreamingMode")).toBe("paragraph");
    expect(syncLiveSettings(base, full)).toEqual(full);
    expect(applyResets(full, plannedResets(full, "conversation")).responseStreamingMode).toBeUndefined();
    for (const value of ["turn", "paragraph"]) {
      const raw = JSON.stringify({ responseStreamingMode: value });
      expect(projectPatch(parseProjectChanges(raw))).toEqual({ responseStreamingMode: value });
    }
    expect(parseProjectChanges('{"responseStreamingMode":true}')).toBeNull();
  });
});
