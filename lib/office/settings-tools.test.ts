import { describe, expect, it } from "vitest";
import type { AppSettings } from "../types";
import { applyChange, changeText, planChange, readForAgent, SETTINGS_FIELDS } from "./settings-tools";
import { settingsToolsOn, toolGuide } from "./conversation-tools";
import { diffSettings } from "../settings-store";
import { APP_SETTINGS_KEYS, SETTINGS } from "../settings-registry";

const base = { authMode: "subscription", appearance: { preset: "default", textScale: 1.1 } } as AppSettings;

describe("AI が設定を読む・変える道具（追補630）", () => {
  it("会話の道具と本人の許可の両方がそろったときだけ使える", () => {
    expect(settingsToolsOn({ settingsTools: true }, "claude")).toBe(false);
    expect(settingsToolsOn({ conversationTools: true }, "claude")).toBe(false);
    expect(settingsToolsOn({ conversationTools: true, settingsTools: true }, "claude")).toBe(true);
    expect(settingsToolsOn({ conversationTools: true, settingsTools: true }, "gemini")).toBe(false);
    expect(toolGuide("", true)).toContain("settings_change");
    expect(toolGuide("", false)).not.toContain("settings_change");
  });

  it("暗色の別の配色を認識し、壊れた保存値の中身は返さない", () => {
    const stored = { appearance: { preset: "midnight", motion: "private" }, timeFormat: { secret: "private" } } as unknown as AppSettings;
    expect(JSON.parse(readForAgent(stored)).settings).toMatchObject({ colorMode: "dark", motion: "normal", timeFormat: "locale" });
    expect(readForAgent(stored)).not.toContain("private");
    expect(settingsToolsOn({ conversationTools: true, settingsTools: true, conversationJson: "oops" }, "claude")).toBe(false);
  });

  it("選んだ配色を失う変更はまとめて止め、システム連動だけを解除できる", () => {
    for (const preset of ["warm", "mint", "slate", "midnight"]) {
      const saved = { ...base, appearance: { preset, mode: "system" as const, textScale: 1.15 } };
      const same = preset === "midnight" ? "dark" : "light";
      const change = planChange(saved, { changes: { colorMode: same, textScale: 1 } });
      if (typeof change === "string") throw new Error(change);
      expect(change.lines).toHaveLength(2);
      expect(applyChange(saved, change).appearance).toEqual({ preset, mode: undefined, textScale: undefined });
      expect(typeof planChange(saved, { changes: { textScale: 1, colorMode: same === "dark" ? "light" : "dark" } })).toBe("string");
    }
  });

  it("背景とアクセントの個別指定を守り、明暗の組を選んだ場合は同じ組の中で切り替える", () => {
    for (const custom of [{ bg: "#fff8e1" }, { accent: "#152847" }]) {
      const saved = { ...base, appearance: { ...base.appearance, ...custom } };
      for (const colorMode of ["dark", "system"]) {
        expect(typeof planChange(saved, { changes: { chatWidth: "wide", colorMode } })).toBe("string");
      }
      expect(readForAgent(saved)).not.toContain("#");
      expect(typeof planChange(saved, { changes: { chatWidth: "full" } })).toBe("object");
    }
    const theme = { id: "custom-1", name: "夕方", variants: {
      light: { canvas: "#eeddaa", accent: "#873333" }, dark: { canvas: "#122444", accent: "#bbffcc" },
    } };
    const saved = { ...base, appearance: { preset: "mint", themeId: theme.id }, colorThemes: [theme] };
    const change = planChange(saved, { changes: { colorMode: "dark" } });
    if (typeof change === "string") throw new Error(change);
    expect(applyChange(saved, change).appearance).toEqual({ preset: "dark", themeId: theme.id, mode: undefined });
    expect(typeof planChange({ ...saved, colorThemes: [] }, { changes: { colorMode: "dark" } })).toBe("string");
  });

  it("今の値と選べる値を返す", () => {
    const read = JSON.parse(readForAgent(base));
    expect(read.settings).toMatchObject({ colorMode: "light", textScale: 1.1, sendKey: "enter", chatWidth: "comfortable" });
    expect(read.allowed.colorMode).toEqual(["light", "dark", "system"]);
    expect(Object.keys(read.settings)).toEqual(Object.keys(SETTINGS_FIELDS));
  });

  it("知らない名前・選べない値・形の違いは1つでもあれば何も変えない", () => {
    for (const args of [
      { changes: { colorMode: "dark", authMode: "apikey" } },
      { changes: { colorMode: "purple" } },
      { changes: { textScale: 5 } },
      { changes: { __proto__: "x" } },
      { changes: {} },
      { changes: "dark" },
      { changes: { colorMode: "dark" }, extra: true },
      null,
    ]) expect(typeof planChange(base, args)).toBe("string");
  });

  it("変えた項目だけを外観とそれ以外に分けて1回で保存できる形にする", () => {
    const change = planChange(base, { changes: { colorMode: "dark", textScale: 1.1, sendKey: "multiline", chatWidth: "full" } });
    if (typeof change === "string") throw new Error(change);
    // 同じ値（textScale）は変えた行に入れない
    expect(change.lines.map((l) => l.key)).toEqual(["colorMode", "sendKey", "chatWidth"]);
    const next = applyChange(base, change);
    expect(next.appearance).toMatchObject({ preset: "dark", textScale: 1.1 });
    expect(next.ctrlEnterToSend).toBe("multiline");
    const { patch, appearance } = diffSettings(base, next);
    expect(Object.keys(patch).sort()).toEqual(["chatWidth", "ctrlEnterToSend"]);
    expect(appearance).toEqual({ preset: "dark", mode: undefined });
    expect(next.authMode).toBe("subscription");
  });

  it("既定に戻す値は保存から消す", () => {
    const now = { ...base, appearance: { mode: "system" as const, contrast: "high" as const }, chatWidth: "wide" as const };
    const change = planChange(now, { changes: { contrast: "normal", chatWidth: "comfortable", colorMode: "system" } });
    if (typeof change === "string") throw new Error(change);
    expect(change.lines.map((l) => l.key)).toEqual(["contrast", "chatWidth"]);
    const next = applyChange(now, change);
    expect(next.appearance?.contrast).toBeUndefined();
    expect(next.chatWidth).toBeUndefined();
  });

  it("会話に出す文は日英で、項目名と前後の値と戻し方を書く", () => {
    const change = planChange(base, { changes: { colorMode: "dark", textScale: 1.3 } });
    if (typeof change === "string") throw new Error(change);
    const ja = changeText(change, "ja");
    expect(ja).toContain("明暗：明るい → 暗い");
    expect(ja).toContain("文字の大きさ：110% → 130%");
    expect(ja).toContain("元に戻す");
    expect(changeText(change, "en")).toContain("Light or dark: Light → Dark");
  });

  it("設定の一覧に載っていて、既定はオフ", () => {
    expect(SETTINGS.find((s) => s.id === "settingsTools")?.section).toBe("permissions");
    expect(APP_SETTINGS_KEYS).toContain("settingsTools");
  });
});
