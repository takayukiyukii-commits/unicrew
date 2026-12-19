import type { ThemeColors, ThemeVariants } from "./color-themes";

// CSS 文字列そのものを画面や保存領域に渡さない。変更できるのは明暗別の7色だけ。
const keys = {
  "--color-bg": "canvas", "--color-accent": "accent", "--color-surface": "surface",
  "--color-border": "border", "--color-text": "text", "--color-muted": "muted", "--color-accent-soft": "accentSoft",
} as const satisfies Record<string, keyof ThemeColors>;
const sides = ["light", "dark"] as const;
export const CSS_LIMIT = 4096;

export function paletteCss(variants: ThemeVariants) {
  return sides.map(side => {
    const declarations = Object.entries(keys).flatMap(([variable, key]) => {
      const color = variants[side][key];
      return color ? ["  " + variable + ": " + color + ";"] : [];
    });
    return ':root[data-theme-side="' + side + '"] {\n' + declarations.join("\n") + "\n}";
  }).join("\n\n");
}

/** :root は明暗の両方、明暗指定は該当側だけに使う。指定がなければ明暗別の自動調整に戻す。 */
export function parsePaletteCss(input: string, base: ThemeVariants): ThemeVariants | null {
  if (!input || input.length > CSS_LIMIT || /[^\t\n\r\x20-\x7e]/.test(input)) return null;
  let source = input.replace(/\/\*[\s\S]*?\*\//g, " ").trim();
  if (!source) return null;
  const rules = new Map<string, Partial<ThemeColors>>();
  while (source) {
    const rule = /^:root(?:\[data-theme-side="(light|dark)"\])?\s*\{([^{}]+)\}/.exec(source);
    if (!rule) return null;
    const side = rule[1] ?? "both";
    if (rules.has(side)) return null;
    const colors: Partial<ThemeColors> = {};
    for (const row of rule[2].trim().replace(/;$/, "").split(";")) {
      const found = /^(--[a-z-]+)\s*:\s*#([a-f\dA-F]{3}|[a-f\dA-F]{6})$/.exec(row.trim());
      if (!found || !Object.hasOwn(keys, found[1])) return null;
      const key = keys[found[1] as keyof typeof keys];
      if (Object.hasOwn(colors, key)) return null;
      const hex = found[2].toLowerCase();
      colors[key] = "#" + (hex.length === 3 ? hex.replace(/./g, "$&$&") : hex);
    }
    rules.set(side, colors);
    source = source.slice(rule[0].length).trim();
  }
  const result = { ...base };
  for (const side of sides) {
    if (!rules.has(side) && !rules.has("both")) continue;
    const { canvas, accent } = base[side];
    result[side] = { canvas, accent, ...rules.get("both"), ...rules.get(side) };
  }
  return result;
}
