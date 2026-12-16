import { afterEach, describe, expect, it } from "vitest";
import { applyAppearance, contrastRatio, resolveVars, themeVars } from "./appearance";
import { colorFile, colorKey, colorName, nextColorName, parseColorFile, readThemes, THEME_LIMIT } from "./color-themes";
import { applyResets, plannedResets } from "./settings-registry";
import { saveChanges, syncLiveSettings } from "./settings-store";
import type { AppSettings } from "./types";

const light = { canvas: "#eeddaa", accent: "#873333" };
const dark = { canvas: "#122444", accent: "#bbffcc" };
const theme = { id: "custom-1", name: "夕方", variants: { light, dark } };
const json = { format: "unicrew-theme", version: 1, name: theme.name, variants: theme.variants };
const key = "unicrew.settings.v2";
const base = { authMode: "subscription", showActivity: false, colorThemes: [theme] } as AppSettings;
const active = { ...base, appearance: { themeId: theme.id } };
afterEach(() => { localStorage.removeItem(key); applyAppearance(undefined); });

describe("自分の配色", () => {
  it("名前と明暗2組を読み書きし、端末内のIDは入れない", () => {
    expect(colorFile(theme)).toEqual(json);
    expect(parseColorFile("\uFEFF" + JSON.stringify(colorFile(theme)))).toEqual({ name: theme.name, variants: theme.variants });
    expect(readThemes(undefined)).toEqual([]);
    expect(readThemes([theme])).toEqual([theme]);
    expect(() => colorFile({ ...theme, extra: "秘密" } as typeof theme)).toThrow("PALETTE_INVALID");
  });
  it("異なる版、余分な項目、欠けた組、大きすぎるファイルは採用しない", () => {
    for (const other of [
      [], null, "a", { ...json, id: "x" }, { ...json, name: "" }, { ...json, format: "other" },
      { ...json, version: 2 }, { ...json, version: "1" }, { ...json, variants: { light } },
      { ...json, variants: { dark, light, css: {} } },
      { ...json, variants: { dark, light: { ...light, account: "unrelated" } } },
      ...["#aaa", "#00000000", "red", "#AAAAAG", "url(x)", ["#123456"], null].map((canvas) =>
        ({ ...json, variants: { light, dark: { canvas, accent: dark.accent } } })),
    ]) expect(parseColorFile(JSON.stringify(other))).toBeNull();
    expect(parseColorFile(":")).toBeNull();
    expect(parseColorFile(" ".repeat(16384) + JSON.stringify(json))).toBeNull();
  });
  it("48文字の名前も複製できる。似た名前や隠し文字を区別", () => {
    const name = "海".repeat(48);
    expect(colorName(" " + name + " ")).toBe(name);
    for (const invalid of ["", " ", 1, "x\n", "x\u202e", "x\u200b", "\u2800", "\u0301", name + "z"]) {
      expect(colorName(invalid)).toBe("");
    }
    expect(colorKey(" Ｂｌｕｅ  朝 ")).toBe(colorKey("Blue 朝"));
    const copy = nextColorName(name, [{ ...theme, name }]);
    expect(copy).toBe(name.slice(0, 44) + " (2)");
    expect(nextColorName("Blue", [{ ...theme, name: "BLUE" }, { ...theme, name: "Blue (2)" }])).toBe("Blue (3)");
    expect(readThemes([theme, { ...theme, id: "other" }])).toBeNull();
    expect(readThemes([theme, { ...theme, name: "区別" }])).toBeNull();
    expect(readThemes([{ ...theme, id: "../../secret" }])).toBeNull();
    const many = Array.from({ length: THEME_LIMIT + 1 }, (_, i) => ({ ...theme, id: "a-" + i, name: "色" + i }));
    expect(readThemes(many.slice(1))).toHaveLength(THEME_LIMIT);
    expect(readThemes(many)).toBeNull();
  });
  it("端末の明暗、手動の明暗、失われた配色、既存の背景を分ける", () => {
    const a = { ...active.appearance, preset: "midnight", bg: "#abc", accent: "#ccc" };
    expect(resolveVars(a, false, [theme])).toMatchObject({ bg: dark.canvas, accent: dark.accent });
    expect(resolveVars(a, false, [])).toMatchObject({ bg: "#abc", accent: "#ccc" });
    expect(resolveVars({ ...a, mode: "system" }, false, [theme]).bg).toBe(light.canvas);
    expect(resolveVars({ ...a, mode: "system" }, true, [theme]).bg).toBe(dark.canvas);
    expect(resolveVars({ ...a, preset: "warm" }, true, [theme]).bg).toBe(light.canvas);
  });
  it("中間色・明暗の反転・同色でも見本と設定欄の文字を読める", () => {
    const get = (name: string) => document.documentElement.style.getPropertyValue("--color-" + name);
    const colors = ["#000000", "#ffffff", "#777777", "#757575", "#808080", "#10554a", "#ff2200", "#ffdd00"];
    for (const canvas of colors) for (const accent of colors) {
      const side = { canvas, accent };
      const v = themeVars(side);
      for (const bg of [v.bg, v.surface, v.accentSoft]) for (const text of [v.text, v.muted]) {
        expect(contrastRatio(text, bg)).toBeGreaterThanOrEqual(4.5);
      }
      for (const contrast of ["normal", "high"] as const) {
        applyAppearance({ ...active.appearance, contrast }, [{ ...theme, variants: { light: side, dark } }]);
        for (const bg of ["surface", "panel", "picked"]) for (const text of ["text", "secondary-text", "panel-accent"]) {
          expect(contrastRatio(get(text), get(bg))).toBeGreaterThanOrEqual(contrast === "high" ? 7 : 4.5);
        }
      }
    }
  });
  it("初期化で選択だけを戻し、別の窓で追加・削除した配色を消さない", () => {
    const before = { ...base, colorThemes: undefined };
    expect(syncLiveSettings(before, active)).toEqual(active);
    for (const section of [undefined, "appearance"] as const) {
      const initial = applyResets(active, plannedResets(active, section));
      expect(initial.colorThemes).toEqual([theme]);
      expect(initial.appearance?.themeId).toBeUndefined();
    }
    localStorage.setItem(key, JSON.stringify(before));
    expect(saveChanges(base, active).ok).toBe(false);
    expect(saveChanges(before, active).ok).toBe(true);
    const changes = { ...active, colorThemes: [{ ...theme, name: "夏" }] };
    expect(saveChanges(active, changes).ok).toBe(true);
    expect(saveChanges(active, before).ok).toBe(false);
    expect(saveChanges(changes, { ...changes, colorThemes: [theme, theme] }).ok).toBe(false);
    expect(JSON.parse(localStorage.getItem(key)!).colorThemes).toEqual(changes.colorThemes);
    expect(saveChanges(changes, before).ok).toBe(true);
  });
});
