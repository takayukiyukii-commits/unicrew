// AI が UNICREW の外観と動作の設定を読む・変える道具（追補630）。既定オフ。変えた中身は会話に出す。
// 「読む道具で今の値と選べる値を返し、変える道具は利用者が頼んだときだけ」という分け方は
// T3 Code 64fe9a63 apps/server/src/mcp/toolkits/theme/tools.ts（t3_theme_read／t3_theme_set）を参考にした。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// MCP サーバーの追加・変更は「コマンドを起動できる」のと同じ重さなので、ここでは扱わない。
import type { AppSettings } from "../types";
import type { AppearanceSettings } from "../appearance";
import { normalizeTextScale, resolveVars, TEXT_SCALES } from "../appearance";
import { paletteHex, readThemes } from "../color-themes";
import { timeFormats } from "../time-format";
import { t, type Locale } from "../i18n";

type Choice = string | number;
type Field = {
  values: readonly Choice[];
  read: (s: AppSettings) => Choice;
  write: (v: Choice) => { patch?: Partial<AppSettings>; appearance?: Partial<AppearanceSettings> };
};

const SEND = { enter: false, "ctrl-enter": true, multiline: "multiline" } as const;
const sendOf = (v: AppSettings["ctrlEnterToSend"]) => v === "multiline" ? "multiline" : v === true ? "ctrl-enter" : "enter";

/** ここで扱うのは選択式の表示設定のみ。値の指定がない場合は設定画面の既定に戻す。 */
function option<K extends keyof AppSettings>(key: K, fallback: string, other: readonly Exclude<AppSettings[K], undefined>[]): Field {
  return {
    values: [fallback, ...other as readonly string[]],
    read: (settings) => typeof settings[key] === "string" ? String(settings[key]) : fallback,
    write: (value) => ({ patch: { [key]: value === fallback ? undefined : value } }),
  };
}

/** 名前は AI に見せるので変えない。値はどれも設定画面で選べるものだけ。 */
export const SETTINGS_FIELDS: Record<string, Field> = {
  chatSort: option("chatSort", "latest", ["created", "title"]),
  chatGrouping: option("chatGrouping", "project", ["flat"]),
  assignmentView: option("assignmentView", "panel", ["center"]),
  sideView: option("sideView", "pair", ["alone"]),
  reviewLayout: option("reviewLayout", "unified", ["split"]),
  reviewColors: option("reviewColors", "default", ["blueOrange", "purpleGreen", "mono"]),
  previewWidth: option("previewWidth", "fit", ["phone", "tablet", "desktop"]),
  previewTheme: option("previewTheme", "system", ["dark", "light"]),
  colorMode: {
    values: ["light", "dark", "system"],
    read: (s) => s.appearance?.mode === "system" ? "system" : (s.appearance?.preset === "dark" || s.appearance?.preset === "midnight") ? "dark" : "light",
    write: (v) => ({ appearance: v === "system" ? { mode: "system" } : { preset: v === "dark" ? "dark" : "default", mode: undefined } }),
  },
  contrast: {
    values: ["normal", "high"],
    read: (s) => s.appearance?.contrast ?? "normal",
    write: (v) => ({ appearance: { contrast: v === "high" ? "high" : undefined } }),
  },
  motion: {
    values: ["normal", "reduce"],
    read: (s) => s.appearance?.motion ?? "normal",
    write: (v) => ({ appearance: { motion: v === "reduce" ? "reduce" : undefined } }),
  },
  textScale: {
    values: TEXT_SCALES,
    read: (s) => normalizeTextScale(s.appearance?.textScale),
    write: (v) => ({ appearance: { textScale: v === 1 ? undefined : v as number } }),
  },
  chatWidth: {
    values: ["comfortable", "wide", "full"],
    read: (s) => s.chatWidth ?? "comfortable",
    write: (v) => ({ patch: { chatWidth: v === "comfortable" ? undefined : v as AppSettings["chatWidth"] } }),
  },
  responseStreaming: {
    values: ["paragraph", "turn"],
    read: (s) => s.responseStreamingMode ?? "paragraph",
    write: (v) => ({ patch: { responseStreamingMode: v === "paragraph" ? undefined : "turn" } }),
  },
  timeFormat: {
    values: timeFormats,
    read: (s) => s.timeFormat ?? "locale",
    write: (v) => ({ patch: { timeFormat: v === "locale" ? undefined : v as AppSettings["timeFormat"] } }),
  },
  sendKey: {
    values: Object.keys(SEND),
    read: (s) => sendOf(s.ctrlEnterToSend),
    write: (v) => ({ patch: { ctrlEnterToSend: SEND[v as keyof typeof SEND] || undefined } }),
  },
};

const plain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** settings_read の返事。今の値と、選べる値。 */
function currentValue(field: Field, settings: AppSettings): Choice {
  const value = field.read(settings);
  // 壊れた保存値や、古い形式の自由記述を AI への返事・会話本文に流さない。
  return field.values.includes(value) ? value : field.read({} as AppSettings);
}

export function readForAgent(settings: AppSettings): string {
  return JSON.stringify({
    settings: Object.fromEntries(Object.entries(SETTINGS_FIELDS).map(([k, f]) => [k, currentValue(f, settings)])),
    allowed: Object.fromEntries(Object.entries(SETTINGS_FIELDS).map(([k, f]) => [k, f.values])),
    note: "Change these only when the user asks. MCP servers cannot be changed here.",
  });
}

/** 窓内の照合用。AI に渡さない配色が読み取り後に変わった場合も書き込みを止める。 */
export function settingsSnapshot(settings: AppSettings) {
  const { preset, bg, accent, themeId } = settings.appearance ?? {};
  return JSON.stringify([readForAgent(settings), preset, bg, accent, themeId, settings.colorThemes]);
}

export type SettingsChange = {
  lines: { key: string; before: Choice; after: Choice }[];
  patch: Partial<AppSettings>;
  appearance: Partial<AppearanceSettings> | null;
};

/** 保存名やテーマIDを明かさず、実際に表示する色だけを返す。 */
export function themeReport(settings: AppSettings) {
  const current = JSON.parse(readForAgent(settings)).settings;
  const side = (dark: boolean) => {
    const selected = current.colorMode === (dark ? "dark" : "light");
    const colors = resolveVars(selected ? settings.appearance : { ...settings.appearance, mode: "system" }, dark, settings.colorThemes);
    return { canvas: paletteHex(colors.bg) ? colors.bg : null, accent: paletteHex(colors.accent) ? colors.accent : null };
  };
  return { mode: current.colorMode, contrast: current.contrast, light: side(false), dark: side(true) };
}

export function planTheme(settings: AppSettings, args: Record<string, unknown>, id: string): SettingsChange | string {
  const previous = readThemes(settings.colorThemes);
  const { name, mode, lightCanvas, lightAccent, darkCanvas, darkAccent } = args;
  if (!previous || Object.keys(args).some((k) => !["name", "mode", "lightCanvas", "lightAccent", "darkCanvas", "darkAccent"].includes(k)) ||
      typeof name !== "string" || name.length > 48 || (mode !== undefined && mode !== "light" && mode !== "dark" && mode !== "system")) {
    return "Check the name, appearance and light/dark color values.";
  }
  const variants = { light: { canvas: lightCanvas, accent: lightAccent }, dark: { canvas: darkCanvas, accent: darkAccent } };
  const colorThemes = readThemes([...previous, { id, name, variants }]);
  if (!colorThemes) return "Use a new name and four #RRGGBB colors. Check the palette limit.";
  // 設定画面で選び直せるよう、既存の組を上書きしない。個別設定は残す。
  const appearance: AppearanceSettings = { themeId: id };
  if (mode === "system") appearance.mode = "system";
  if (mode === "dark" || mode === "light") {
    appearance.mode = undefined;
    appearance.preset = mode === "light" ? "default" : "dark";
  }
  const before = themeReport(settings);
  const palette = (value: typeof before) => [value.light.canvas, value.light.accent, value.dark.canvas, value.dark.accent].join(" / ");
  const after = themeReport({ ...settings, colorThemes, appearance: { ...settings.appearance, ...appearance } });
  const lines: SettingsChange["lines"] = [{ key: "palette", before: palette(before), after: palette(after) }];
  if (before.mode !== after.mode) lines.push({ key: "colorMode", before: before.mode, after: after.mode });
  return { patch: { colorThemes }, appearance, lines };
}

/** settings_change の中身を確かめる。1つでもおかしければ何も変えない。 */
export function planChange(settings: AppSettings, args: unknown): SettingsChange | string {
  if (!plain(args) || Object.keys(args).length !== 1 || !plain(args.changes)) return "Pass {\"changes\": {name: value}}.";
  const entries = Object.entries(args.changes);
  if (!entries.length || entries.length > Object.keys(SETTINGS_FIELDS).length) return "Pass at least one change.";
  const change: SettingsChange = { lines: [], patch: {}, appearance: null };
  for (const [key, value] of entries) {
    const field = Object.hasOwn(SETTINGS_FIELDS, key) ? SETTINGS_FIELDS[key] : undefined;
    if (!field) return "Unknown setting: " + key.slice(0, 40) + ". Call settings_read for the names.";
    if (!field.values.includes(value as Choice)) return `Use one of ${JSON.stringify(field.values)} for ${key}.`;
    const before = currentValue(field, settings);
    if (before === value) continue;
    const out = field.write(value as Choice);
    // システム連動を外すだけなら、手で選んだ配色を残す。別の配色になるときは本人に任せる。
    const { preset, bg, accent, themeId } = settings.appearance ?? {};
    if (key === "colorMode" && (bg || accent)) {
      return "Custom background or accent colors are in use. Ask the user to change the palette in Appearance.";
    }
    const paired = themeId && readThemes(settings.colorThemes)?.some((theme) => theme.id === themeId);
    if (key === "colorMode" && !paired && value !== "system" && preset && preset !== "default" && preset !== "dark") {
      if (value !== (preset === "midnight" ? "dark" : "light")) {
        return "This would replace the user's color preset. Ask them to select another preset in Appearance.";
      }
      out.appearance = { mode: undefined };
    }
    if (out.patch) Object.assign(change.patch, out.patch);
    if (out.appearance) change.appearance = { ...change.appearance, ...out.appearance };
    change.lines.push({ key, before, after: value as Choice });
  }
  return change;
}

/** 保存する全体（外観とそれ以外を1回で書くため）。 */
export function applyChange(base: AppSettings, change: SettingsChange): AppSettings {
  return { ...base, ...change.patch, appearance: change.appearance ? { ...base.appearance, ...change.appearance } : base.appearance };
}

const label = (locale: Locale, key: string, value: Choice) => {
  if (key === "palette") return String(value);
  if (key === "textScale") return Math.round(Number(value) * 100) + "%";
  const id = `aiSettings.${key}.${String(value).replace(".", "_")}`;
  const text = t(id, undefined, locale);
  return text === id ? String(value) : text;
};

/** 会話に出す文。何をどう変えたかと、戻し方。 */
export function changeText(change: SettingsChange, locale: Locale): string {
  return [
    "**" + t("aiSettings.changed", undefined, locale) + "**",
    ...change.lines.map(({ key, before, after }) =>
      `- ${t("aiSettings." + key, undefined, locale)}${locale === "ja" ? "：" : ": "}${label(locale, key, before)} → ${label(locale, key, after)}`),
    "", t("aiSettings.undo", undefined, locale),
  ].join("\n");
}
