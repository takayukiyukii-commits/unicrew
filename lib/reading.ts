// T3 Code 64fe9a63 apps/web/src/appearanceFonts.ts と packages/contracts/src/settings.ts を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { DEFAULT_TERMINAL_FONT_SIZE, MAX_TERMINAL_FONT_SIZE, MIN_TERMINAL_FONT_SIZE } from "./terminal-prefs";

export const fontRoles = ["interface", "chat", "code", "terminal"] as const;
export type FontRole = typeof fontRoles[number];
export type ReadingSettings = Partial<Record<`${FontRole}Font`, string> & Record<`${FontRole}Size`, number> & {
  wordWrap: boolean;
  fontSmoothing: boolean;
}>;

export const textSizes = {
  interface: { min: 12, max: 20, regular: 16 },
  chat: { min: 12, max: 20, regular: 14 },
  code: { min: 10, max: 18, regular: 13 },
  terminal: { min: MIN_TERMINAL_FONT_SIZE, max: MAX_TERMINAL_FONT_SIZE, regular: DEFAULT_TERMINAL_FONT_SIZE },
};

const sans = '"Segoe UI", "Yu Gothic UI", system-ui, sans-serif';
const code = '"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace';
const terminal = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Courier New", monospace';

export function fontSize(role: FontRole, value: unknown) {
  const { min, max, regular } = textSizes[role];
  if (typeof value !== "number" || !Number.isFinite(value)) return regular;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 端末の書体名だけを受け取る。CSSやURL・制御文字・他の指定は引き継がない。 */
export function localFontName(value: unknown) {
  if (typeof value !== "string" || value.length > 80) return "";
  return /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*$/u.test(value.trim()) ? value.trim() : "";
}

export function fontStack(role: FontRole, value: unknown) {
  const name = localFontName(value);
  const fallback = role === "terminal" ? terminal : role === "code" ? code : sans;
  return name ? `"${name}", ${fallback}` : fallback;
}

/** 別窓で開いたファイルと差分にも、タブや編集中の原稿を保って反映する。 */
export function editorOptions(settings: ReadingSettings) {
  return {
    fontFamily: fontStack("code", settings.codeFont),
    fontSize: fontSize("code", settings.codeSize),
    wordWrap: settings.wordWrap === false ? "off" as const : "on" as const,
  };
}

/** 画面は rem の基準、会話とコードは個別の px。PC側の表示倍率はそのまま重ねる。 */
export function applyReading(root: HTMLElement, settings: ReadingSettings) {
  const style = root.style;
  for (const role of ["interface", "chat", "code"] as const) {
    const family = settings[`${role}Font`];
    const key = role === "interface" ? "--font-sans" : role === "chat" ? "--font-composer" : "--font-mono";
    if (localFontName(family)) style.setProperty(key, fontStack(role, family));
    else style.removeProperty(key);
  }
  if (localFontName(settings.interfaceFont)) style.setProperty("--reading-ui", "var(--font-sans)");
  else style.removeProperty("--reading-ui");
  const size = fontSize("interface", settings.interfaceSize);
  if (size !== textSizes.interface.regular) style.fontSize = `${size}px`;
  else style.removeProperty("font-size");
  style.setProperty("--font-size-prompt", `${fontSize("chat", settings.chatSize)}px`);
  style.setProperty("--font-size-code", `${fontSize("code", settings.codeSize)}px`);
  style.setProperty("--font-smoothing", settings.fontSmoothing === false ? "auto" : "antialiased");
  root.dataset.wrapCode = String(settings.wordWrap !== false);
}
