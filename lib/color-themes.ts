// T3 Code 64fe9a63 apps/web/src/themePalette.ts の読込・検査・書き出しを色の組に限定。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { findHiddenChars } from "./hidden-chars";

export type ThemeSide = "light" | "dark";
const extraColors = ["surface","border","text","muted","accentSoft"] as const;
export type ThemeColors = { canvas: string; accent: string } & Partial<Record<typeof extraColors[number], string>>;
export type ThemeVariants = Record<ThemeSide, ThemeColors>;
export interface NamedColors { name: string; variants: ThemeVariants }
export interface ColorTheme extends NamedColors { id: string }
export const THEME_LIMIT = 100;
export const THEME_FILE_LIMIT = 16 * 1024;

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function colorName(value: unknown): string {
  if (typeof value !== "string" || value.length > 128 || Array.from(value.trim()).length > 48 ||
      /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u2800]/u.test(value) || findHiddenChars(value).length ||
      !/[^\p{M}\p{Z}\p{Cf}]/u.test(value)) return "";
  return value.trim();
}

export function colorKey(name: string) {
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

export function paletteHex(value: unknown): value is string {
  return typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
}

function validSide(value: unknown): value is ThemeColors {
  if (!value || typeof value !== "object") return false;
  const keys = ["canvas", "accent", ...extraColors.filter(key => Object.hasOwn(value, key))];
  return record(value, keys) && keys.every(key => paletteHex(value[key]));
}

function namedColors(raw: Record<string, unknown>): NamedColors | null {
  const name = colorName(raw.name);
  const sides = raw.variants;
  if (!name || !record(sides, ["light", "dark"]) || !validSide(sides.light) || !validSide(sides.dark)) return null;
  return { name, variants: { light: sides.light, dark: sides.dark } };
}

export function readThemes(raw: unknown): ColorTheme[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > THEME_LIMIT) return null;
  const result: ColorTheme[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of raw) {
    if (!record(item, ["id", "name", "variants"]) || typeof item.id !== "string" ||
        !/^[a-z0-9][a-z0-9-]{0,47}$/.test(item.id)) return null;
    const colors = namedColors(item);
    if (!colors || ids.has(item.id) || names.has(colorKey(colors.name))) return null;
    ids.add(item.id);
    names.add(colorKey(colors.name));
    result.push({ id: item.id, ...colors });
  }
  return result;
}

export function nextColorName(name: string, themes: ColorTheme[]): string {
  const used = new Set(themes.map((t) => colorKey(t.name)));
  if (!used.has(colorKey(name))) return name;
  for (let i = 2; ; i++) {
    const tail = ` (${i})`;
    const candidate = Array.from(name).slice(0, 48 - tail.length).join("").trimEnd() + tail;
    if (!used.has(colorKey(candidate))) return candidate;
  }
}

/** 取り込むのは配色だけ。ファイル側の識別子で手元の配色を上書きしない。 */
function formatVersion({ variants }: NamedColors) {
  return Object.values(variants).some(side => Object.keys(side).length > 2) ? 2 : 1;
}

export function parseColorFile(text: string): NamedColors | null {
  if (text.length > THEME_FILE_LIMIT || new TextEncoder().encode(text).length > THEME_FILE_LIMIT) return null;
  try {
    const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (!record(data, ["format", "version", "name", "variants"]) ||
        data.format !== "unicrew-theme") return null;
    const item = namedColors(data);
    return item && data.version === formatVersion(item) ? item : null;
  } catch { return null; }
}

export function colorFile(item: ColorTheme) {
  const checked = readThemes([item])?.[0];
  if (!checked) throw new Error("PALETTE_INVALID");
  return { format: "unicrew-theme", version: formatVersion(checked), name: checked.name, variants: checked.variants };
}

export async function exportColors(item: ColorTheme, english: boolean): Promise<boolean> {
  const theme = colorFile(item);
  const { isTauri } = await import("./tauri");
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const saved = await invoke<boolean>("save_color_theme", { theme, english });
    if (typeof saved !== "boolean") throw new Error("COPY_WRITE");
    return saved;
  }
  // ブラウザーでの確認時はファイル名を固定し、画面や本文を送り出さない。
  const href = URL.createObjectURL(new Blob([JSON.stringify(theme, null, 2) + "\n"], { type: "application/json" }));
  try {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = "UNICREW-theme.json";
    anchor.click();
  } finally { setTimeout(() => URL.revokeObjectURL(href), 10_000); }
  return true;
}
