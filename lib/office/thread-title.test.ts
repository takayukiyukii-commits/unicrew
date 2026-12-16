import { describe, expect, it } from "vitest";
import { formatThreadTitleContext, limitTitleMessage, localTitle, titlePrompt, validTitle } from "./thread-title";
import type { BossMessage } from "./types";
import { checkBindings, defaultBindings, matchShortcut, shortcutFor, type Binding } from "../shortcuts";

const msg = (text: string, extra: Partial<BossMessage> = {}): BossMessage =>
  ({ kind: "boss", staffId: null, instruction: true, id: text, at: 1, text, ...extra });

describe("会話の題", () => {
  it("添付、AIの発言、引用、承認、自動の文、未送信・送信不明の追加指示を含めない", () => {
    const log = [
      msg("最初の依頼"), msg("ファイル", { manualAttachment: true }), msg("承認", { instruction: undefined }),
      msg("生成中", { kind: "lead" }), msg("引継ぎ", { handoffDraft: "本文" }), msg("戻す", { rewindDraft: "原稿" }),
      msg("AIの作業", { staffId: "a" }), msg("未確認", { steering: "unknown" }), msg("まだ", { steering: "sending" }),
      msg("共有", { steering: "sent", instruction: undefined }), msg("自動", { kind: "system" }),
    ];
    const before = JSON.stringify(log);
    expect(formatThreadTitleContext(log)).toBe("USER:\n最初の依頼\n\nUSER:\n共有");
    expect(localTitle(log)).toBe("最初の依頼");
    expect(localTitle([msg("おす"), msg("日程を作る"), msg("地図を探す"), msg("ありがとう")])).toBe("地図を探す");
    expect(JSON.stringify(log)).toBe(before);
  });
  it("長い履歴でも先頭と直近、文字の両端を残し、不完全な文字を作らない", () => {
    const row = "𠮷".repeat(9000);
    const context = formatThreadTitleContext(Array.from({ length: 200 }, (_, i) => msg("[" + i + "]" + row + "end" + i)));
    expect(context.length).toBeLessThanOrEqual(8000);
    expect(context).toContain("[0]");
    expect(context).toContain("[199]");
    expect(context).toContain("end199");
    expect(context).toContain("[Content truncated]");
    expect(context).not.toMatch(/\p{Cs}/u);
    expect(context).not.toContain("end2");
    for (let n = 0; n < 100; n++) {
      const part = limitTitleMessage(row, n);
      expect(part.length).toBeLessThanOrEqual(n);
      expect(part).not.toMatch(/\p{Cs}/u);
    }
    expect(localTitle([msg("a".repeat(39) + "𠮷")])).toBe("a".repeat(39));
  });
  it("材料がない、または指示に不可視の文字がある場合は送信文を作らない", () => {
    expect(titlePrompt([], "ja", "販売")).toBe("");
    expect(titlePrompt([msg("依頼")], "ja", "秘密\u202E")).toBe("");
    expect(titlePrompt([msg("依頼")], "ja", "20文字以内")).toContain("20文字以内\n\nUSER:\n依頼");
    expect(titlePrompt([msg("入力")], "en")).toContain("English title");
    expect(localTitle([msg("# 外出先で読みたい\n長い本文")])).toBe("外出先で読みたい");
  });
  it("制御、指示記号、空白と複数行を題にしない", () => {
    for (const bad of [" ", "\u202E管理", "x\n", "a\u2028b", "ab\u0001", "[[task:x]]", "x".repeat(41), "a\udc01"]) {
      expect(validTitle(bad)).toBeNull();
    }
    expect(validTitle(" タイトル ")).toBe("タイトル");
  });
  it("既定の割り当てを奪わず、会話だけでキーを登録できる", () => {
    expect(shortcutFor(defaultBindings("mac"), "regenerateTitle", "office")).toBeUndefined();
    const binding: Binding = { action: "regenerateTitle", key: "Ctrl+Shift+U", when: "office" };
    expect(checkBindings([binding], "pc")).toBeNull();
    expect(checkBindings([{ ...binding, when: "terminal" }], "pc")?.reason).toBe("reserved");
    const key = new KeyboardEvent("keydown", { key: "u", shiftKey: true, ctrlKey: true });
    expect(matchShortcut([binding], key, "office", "pc")).toBe("regenerateTitle");
    expect(matchShortcut([binding], key, "terminal", "pc")).toBeUndefined();
  });
});
