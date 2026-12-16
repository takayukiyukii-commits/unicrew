"use client";

/** 旧版でターミナル独自に保存していた値。正本は共通の設定で、前の版に戻しても同じ大きさになるようここにも書く。 */
const FONT_SIZE_KEY = "unicrew.terminal.fontSize.v1";

/** 従来の固定値。これが既定＝設定していない人の見た目は変わらない。 */
export const DEFAULT_TERMINAL_FONT_SIZE = 13;
export const MIN_TERMINAL_FONT_SIZE = 9;
export const MAX_TERMINAL_FONT_SIZE = 24;

/**
 * 範囲内に丸める（整数）。壊れた値は**既定へ**倒す。
 * 🚨 null / undefined / "" を Number() に通すと 0 になり、最小サイズ（9px）へ
 * 丸められてしまう。「値が無い」は「小さい」ではないので既定に戻す。
 */
export function clampFontSize(n: unknown): number {
  if (n === null || n === undefined || n === "") {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return DEFAULT_TERMINAL_FONT_SIZE;
  const r = Math.round(v);
  if (r < MIN_TERMINAL_FONT_SIZE) return MIN_TERMINAL_FONT_SIZE;
  if (r > MAX_TERMINAL_FONT_SIZE) return MAX_TERMINAL_FONT_SIZE;
  return r;
}

export function loadTerminalFontSize(): number {
  if (typeof window === "undefined") return DEFAULT_TERMINAL_FONT_SIZE;
  try {
    const raw = localStorage.getItem(FONT_SIZE_KEY);
    if (raw === null) return DEFAULT_TERMINAL_FONT_SIZE;
    return clampFontSize(raw);
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
}

/** 共通の設定を保存できたあとに呼ぶ。前の版向けの写しなので、書けなくても設定の保存は失敗にしない。 */
export function mirrorTerminalFontSize(size: number | undefined): void {
  if (size === undefined || typeof window === "undefined") return;
  try {
    localStorage.setItem(FONT_SIZE_KEY, String(clampFontSize(size)));
  } catch {
    /* 設定そのものは保存できている */
  }
}
