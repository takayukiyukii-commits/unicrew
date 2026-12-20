import { describe, expect, it } from "vitest";
import { APPEARANCE_PRESETS, applyAppearance, contrastRatio, isStandardChat, normalizeTextScale, presetVars,
  resolveVars, TEXT_SCALES, themeVars } from "./appearance";

describe("外観の色を決める", () => {
  it("アクセントを変えると、薄い色だけを同じ背景から作り直す", () => {
    const accent = "#a51257";
    for (const { id, vars } of APPEARANCE_PRESETS) {
      const actual = resolveVars({ preset: id, accent }, false);
      const { accentSoft } = themeVars({ canvas: vars.bg, accent });
      expect(actual).toEqual({ ...vars, accent, accentSoft });
      expect(actual.accentSoft).not.toBe(vars.accentSoft);
    }
  });

  it.each(["#202020", "#1e3a8a", "#808080"])("会話の地を %s にして、面と文字を合わせる", (bg) => {
    const a = { preset: "default", bg };
    const get = (key: string) => document.documentElement.style.getPropertyValue("--color-" + key);
    try {
      applyAppearance(a);
      expect(isStandardChat(a)).toBe(false);
      expect(get("panel")).toBe(bg);
      expect(contrastRatio(get("text"), bg)).toBeGreaterThanOrEqual(4.5);
      expect(resolveVars(a, false)).toEqual(themeVars({ canvas: bg, accent: "#256147" }));
      const accent = "#ff783b";
      applyAppearance({ ...a, accent });
      expect(get("panel")).toBe(bg);
      expect(get("picked")).toBe(themeVars({ canvas: bg, accent }).accentSoft);
      expect(contrastRatio(get("text"), bg)).toBeGreaterThanOrEqual(4.5);
    } finally { applyAppearance(undefined); }
  });

  it("アクセントだけなら会話の地と左の欄は標準のまま、選択行と吹き出しと枠に選んだ色が出る", () => {
    const accent = "#901343";
    const a = { preset: "default", accent };
    const get = (key: string) => document.documentElement.style.getPropertyValue("--standard-" + key);
    try {
      applyAppearance(undefined);
      expect(isStandardChat(undefined)).toBe(true);
      expect(get("picked")).toBe("");
      expect(get("focus")).toBe("#256147");
      applyAppearance(a);
      expect(isStandardChat(a)).toBe(true);
      expect(get("canvas")).toBe("#f3f7f4");
      expect(get("rail")).toBe("#e1ece6");
      expect(get("focus")).toBe(accent);
      expect(document.documentElement.style.getPropertyValue("--custom-ring")).toBe(accent);
      expect(get("picked")).toBe(themeVars({ canvas: get("canvas"), accent }).accentSoft);
      expect(isStandardChat({ ...a, contrast: "high" })).toBe(false);
      expect(isStandardChat({ ...a, themeId: "saved" })).toBe(false);
      expect(isStandardChat({ ...a, mode: "system" })).toBe(false);
      expect(isStandardChat({ ...a, preset: "mint" })).toBe(false);
      applyAppearance({ preset: "default" });
      expect(get("picked")).toBe("");
      expect(get("focus")).toBe("#256147");
      expect(document.documentElement.style.getPropertyValue("--custom-ring")).toBe("");
    } finally { applyAppearance(undefined); }
  });

  it("中間の灰色でも枠に赤みを残し、文字と枠の両方を見分けられる", () => {
    const get = (key: string) => document.documentElement.style.getPropertyValue("--" + key);
    try {
      const a = { bg: "#808080", accent: "#901343" };
      applyAppearance(a);
      const ring = get("custom-ring");
      expect(parseInt(ring.slice(1, 3), 16)).toBeGreaterThan(parseInt(ring.slice(3, 5), 16));
      for (const bg of ["color-panel", "color-surface", "color-picked"]) {
        expect(contrastRatio(ring, get(bg))).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(get("color-panel-accent"), get(bg))).toBeGreaterThanOrEqual(4.5);
      }
      applyAppearance({ ...a, contrast: "high" });
      expect(get("custom-ring")).toBe("");
    } finally { applyAppearance(undefined); }
  });

  it("白黒表示は明示したときだけ。配色自体は変えず、解除と初期化で元に戻る", () => {
    const root = document.documentElement;
    const previous = { preset: "warm", accent: "#2655ad" };
    try {
      applyAppearance(previous);
      expect(root.dataset.grayscale).toBe("false");
      applyAppearance({ ...previous, grayscale: true });
      expect(root.dataset.grayscale).toBe("true");
      expect(root.style.getPropertyValue("--color-accent")).toBe(previous.accent);
      applyAppearance({ ...previous, grayscale: false });
      expect(root.dataset.grayscale).toBe("false");
    } finally {
      applyAppearance(undefined);
    }
  });
  it("選択行、説明、確定ボタンは暗い画面や明暗を入れ替えた背景でも読み取れる", () => {
    const get = (key: string) => document.documentElement.style.getPropertyValue("--color-" + key);
    try {
      for (const preset of APPEARANCE_PRESETS) {
        for (const contrast of ["normal", "high"] as const) {
          for (const bg of [undefined, "#000", "#fff", "#888"]) {
            applyAppearance({ preset: preset.id, bg, contrast });
            const minimum = contrast === "high" ? 7 : 4.5;
            expect(get("picked")).toMatch(/^#[a-f0-9]+$/i);
            for (const backdrop of ["surface", "panel", "picked"]) {
              for (const ink of ["text", "secondary-text", "panel-accent"]) {
                expect(contrastRatio(get(ink), get(backdrop))).toBeGreaterThanOrEqual(minimum);
              }
            }
          }
        }
      }
    } finally { applyAppearance(undefined); }
  });

  it("設定を開くときの配色補正は、独自色の保存値とすでに読める文字の色を変えない", () => {
    const get = (key: string) => document.documentElement.style.getPropertyValue("--color-" + key);
    try {
      applyAppearance({ preset: "default", accent: "#fff" });
      expect(get("accent")).toBe("#fff");
      expect(get("panel-accent")).not.toBe("#fff");
      expect(contrastRatio(get("panel-accent"), get("surface"))).toBeGreaterThanOrEqual(4.5);
      applyAppearance({ preset: "dark", accent: "#bf9" });
      expect(get("panel-accent")).toBe("#bf9");
      expect(contrastRatio("#bf9", "#000")).toBeCloseTo(contrastRatio("#bbff99", "#000000"));
    } finally { applyAppearance(undefined); }
  });

  it("mode の無い古い保存は、今までの配色のまま（R2）", () => {
    expect(resolveVars({ preset: "dark" }, false)).toEqual(presetVars("dark"));
    expect(resolveVars({ preset: "warm", bg: "#123456" }, true).bg).toBe("#123456");
    expect(resolveVars(undefined, true)).toEqual(presetVars("default"));
  });

  it("PC の明るさに合わせる：ダークの PC ならダーク、ライトならライト", () => {
    expect(resolveVars({ preset: "warm", mode: "system" }, true).bg).toBe(presetVars("dark").bg);
    expect(resolveVars({ preset: "warm", mode: "system" }, false).bg).toBe(presetVars("default").bg);
  });

  it("文字をくっきり：どのプリセットでも、文字と背景の比が 7:1 以上", () => {
    for (const p of APPEARANCE_PRESETS) {
      const v = resolveVars({ preset: p.id, contrast: "high" }, false);
      expect(contrastRatio(v.text, v.bg)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(v.muted, v.bg)).toBeGreaterThanOrEqual(7);
    }
  });

  it("文字をくっきり：中間の背景色（#808080 など）を選んでいても 7:1 以上（背景を白か黒に替える）", () => {
    for (const bg of ["#808080", "#777777", "#3b82f6", "#ffcc00", "#123456", "#ffffff", "#000000"]) {
      const v = resolveVars({ preset: "default", bg, contrast: "high" }, false);
      expect(contrastRatio(v.text, v.bg)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(v.text, v.surface)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(v.muted, v.bg)).toBeGreaterThanOrEqual(7);
    }
  });

  it("文字をくっきり：背景を替えても、アクセントが背景に溶けない（3:1 以上）", () => {
    for (const [preset, bg, accent] of [["default", "#808080", "#ffffff"], ["default", "#808080", "#000000"], ["default", "#ffffff", "#ffffff"], ["default", "#000000", "#111111"], ["dark", "", "#000000"], ["default", "#505050", "#000000"], ["default", "#404040", "#ffffff"], ["default", "#404040", "#fafafa"]]) {
      const v = resolveVars({ preset, ...(bg ? { bg } : {}), accent, contrast: "high" }, false);
      expect(contrastRatio(v.accent, v.bg)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(v.accent, v.surface)).toBeGreaterThanOrEqual(3);
      // 替えた色の上の白い文字も読める
      expect(contrastRatio("#ffffff", v.accent)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("毒味：くっきりにしなければ #808080 の背景は 7:1 に届かない", () => {
    const v = resolveVars({ preset: "default", bg: "#808080" }, false);
    expect(contrastRatio(v.text, v.bg)).toBeLessThan(7);
  });

  it("毒味：くっきりにしないと 7:1 に届かないプリセットがある（検査が効いている）", () => {
    const below = APPEARANCE_PRESETS.some((p) => contrastRatio(p.vars.muted, p.vars.bg) < 7);
    expect(below).toBe(true);
  });

  it("コントラスト比の計算：白と黒は 21", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
  });
});

describe("文字の大きさ", () => {
  it("選べる大きさのうち一番近いものにそろえ、壊れた値は 1 にする", () => {
    expect(normalizeTextScale(undefined)).toBe(1);
    expect(normalizeTextScale("1.2")).toBe(1);
    expect(normalizeTextScale(Number.NaN)).toBe(1);
    expect(normalizeTextScale(1.2)).toBe(1.2);
    expect(normalizeTextScale(1.14)).toBe(1.1);
    expect(normalizeTextScale(5)).toBe(1.3);
    expect(normalizeTextScale(0.1)).toBe(0.9);
    expect([...TEXT_SCALES]).toEqual([0.9, 1, 1.1, 1.2, 1.3]);
  });
});
