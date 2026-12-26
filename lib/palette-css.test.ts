import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyAppearance, contrastRatio, railSelection, resolveVars, themeVars } from "./appearance";
import { colorFile, parseColorFile, readThemes } from "./color-themes";
import { CSS_LIMIT, paletteCss, parsePaletteCss } from "./palette-css";

const light = {canvas:"#ffffff",accent:"#224477"};
const dark = {canvas:"#111115",accent:"#6699ff"};
const original = {light,dark};
const sheet = ':root { --color-bg: #faF; --color-border: #456; }\n:root[data-theme-side="dark"] { --color-bg:#000; --color-muted:#bbbbbb }';
describe("配色のCSSは明暗別の色だけを読み書きする",()=>{
  it("左欄と同色に近い選択行でも、会話・メイン・担当は線を付けず背景で区別する", () => {
    const css = readFileSync(join(__dirname, "../app/chat.css"), "utf8");
    const root = document.documentElement;
    const get = (key: string) => root.style.getPropertyValue("--" + key);
    try {
      for (const accent of ["#83b29d", "#85b09b"]) {
        applyAppearance({ preset: "default", accent });
        if (accent === "#83b29d") expect(get("standard-picked")).toBe(get("standard-rail"));
        expect(root.hasAttribute("data-rail-marker")).toBe(true);
        expect(contrastRatio(get("custom-ring"), get("standard-rail"))).toBeGreaterThanOrEqual(3);
      }
      expect(css).toContain("--crew-ring: var(--custom-ring, var(--crew-focus))");
      expect(css).toMatch(/\[data-rail-marker\][^{]+\.crew-project\[aria-current=page\][^{]+\{\s*--crew-selected: var\(--rail-picked\)/);
      expect(css).toMatch(/\.crew-agent-row\[aria-current=true\] \{ background: var\(--rail-picked, color-mix\(in srgb, var\(--crew-selected\) 70%, var\(--crew-rail\)\)\)/);
      expect(css).not.toMatch(/\.crew-(project|agent-row)\[aria-current[^{]*\{[^}]*box-shadow/);
      applyAppearance({ preset: "default", accent: "#111111" });
      expect(root.hasAttribute("data-rail-marker")).toBe(false);
      applyAppearance({ accent: "#83b29d" });
    } finally { applyAppearance(undefined); }
    expect(root.hasAttribute("data-rail-marker")).toBe(false);
  });
  it("選択色のままなら見分けられても、担当カードの70%合成で近くなれば補正する", () => {
    expect(contrastRatio("#ffffff", "#f1f1f1")).toBeGreaterThan(1.11);
    expect(contrastRatio("#ffffff", "#f5f5f5")).toBeLessThan(1.1);
    expect(railSelection("#ffffff", "#f1f1f1", "#111111", 4.5)).toBeTruthy();
    expect(railSelection("#ffffff", "#b0b0b0", "#111111", 4.5)).toBeUndefined();
  });
  it("標準以外でも左欄から選択背景を区別し、題名の読みやすさを保つ", () => {
    const root = document.documentElement;
    const get = (key: string) => root.style.getPropertyValue("--" + key);
    try {
      for (const a of [{ preset: "warm" }, { preset: "mint" }, { preset: "slate" },
        { preset: "default", contrast: "high" as const }, { bg: "#777777", accent: "#777777" }]) {
        applyAppearance(a);
        expect(root.hasAttribute("data-rail-marker")).toBe(true);
        expect(contrastRatio(get("rail-picked"), get("color-surface"))).toBeGreaterThanOrEqual(1.1);
        expect(contrastRatio(get("rail-picked"), get("color-text"))).toBeGreaterThanOrEqual(a.contrast === "high" ? 7 : 4.5);
      }
      applyAppearance(undefined, undefined, 50);
      expect(get("rail-picked")).not.toBe("");
    } finally { applyAppearance(undefined); }
    expect(get("rail-picked")).toBe("");
  });
  it("色の設定前もチャットの標準色と同じ予備の値を使う", () => {
    const css = readFileSync(join(__dirname, "../app/chat.css"), "utf8");
    applyAppearance(undefined);
    for (const key of ["canvas", "rail", "ink", "focus"]) {
      const name = "--standard-" + key;
      const color = document.documentElement.style.getPropertyValue(name);
      expect(color).toMatch(/^#[0-9a-f]{6}$/);
      expect(css).toContain(`var(${name}, ${color})`);
      expect(css).not.toContain(`var(${name})`);
    }
  });
  it("両側の指定より個別の指定を優先し、見本で編集できる形に戻す",()=>{
    const next = parsePaletteCss(" /* test */ "+sheet, original)!;
    expect(next).toEqual({
      light:{...light,canvas:"#ffaaff",border:"#445566"},
      dark:{...dark,canvas:"#000000",border:"#445566",muted:"#bbbbbb"},
    });
    expect(parsePaletteCss(paletteCss(next),original)).toEqual(next);
    expect(parsePaletteCss(paletteCss(original),next)).toEqual(original);
    expect(parsePaletteCss(':root[data-theme-side="light"] { --color-accent:#000 }',next)?.dark).toEqual(next.dark);
    const saved = colorFile({id:"a",name:"Ocean",variants:next});
    expect(saved.version).toBe(2);
    expect(parseColorFile(JSON.stringify(saved))?.variants).toEqual(next);
    expect(parseColorFile(JSON.stringify({...saved,version:1}))).toBeNull();
    expect(colorFile({id:"a",name:"Old",variants:original}).version).toBe(1);
  });
  it("ファイル参照、読みづらい隠し文字、別要素、上書きや不明な宣言は採用しない",()=>{
    for(const other of ["","x".repeat(CSS_LIMIT+1),sheet+sheet,"@import 'file.css';"+sheet,
        "input { color:#fff }",":root:has(a) { --color-bg:#999 }",sheet+"/*",sheet+"\u202e",sheet+";"]){
      expect(parsePaletteCss(other,original)).toBeNull();
    }
    for(const value of ["display:none", "--color-bg: #fff;--color-bg:#000","--color-bg:#888 !important","--color-bg:#fff0",
      "--color-bg: url(https://example.invalid/)","--color-bg:var(--x)","--color-unknown:#fff","--color-text:#fff;opacity:0"]){
      expect(parsePaletteCss(":root{"+value+"}",original)).toBeNull();
    }
    for(const value of ["url(x)","#abc",9,undefined,null]){
      expect(readThemes([{id:"a",name:"x",variants:{light:{...light,text:value},dark}}])).toBeNull();
    }
  });
  it("文字色・面・枠の指定を反映し、読みにくい組み合わせを調整",()=>{
    const changes = parsePaletteCss(":root{--color-text:#234;--color-muted:#345;--color-surface:#eee;--color-border:#777;--color-accent-soft:#ddd}",original)!;
    const v = themeVars(changes.light);
    expect(v).toMatchObject({text:"#223344",muted:"#334455",surface:"#eeeeee",border:"#777777",accentSoft:"#dddddd"});
    const w = themeVars(changes.dark);
    for(const fg of [w.text,w.muted])for(const bg of [w.surface,w.bg,w.accentSoft])expect(contrastRatio(fg,bg)).toBeGreaterThanOrEqual(4.5);
    const high=resolveVars({themeId:"user",preset:"dark",contrast:"high"},false,[{id:"user",name:"Sea",variants:changes}]);
    expect(contrastRatio(high.text,high.bg)).toBeGreaterThanOrEqual(7);
  });
});
