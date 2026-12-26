"use client";

import { readThemes, type ColorTheme, type ThemeColors } from "./color-themes";
import { isTauri } from "./tauri";
import { surfaceValue } from "./surfaces";

/**
 * 外観カスタマイズ（UNI デザイン哲学：使う人のユニークさを反映）。
 *
 * app/globals.css の `@theme` で定義された CSS 変数
 * (--color-bg / surface / border / text / muted / accent / accent-soft)
 * を実行時に documentElement へ上書きするだけの薄い仕組み。
 * - プリセット（複数）から選ぶ
 * - さらに背景色・アクセント色を任意の色で個別上書き可能
 * 未設定なら globals.css の既定がそのまま効く（＝既存ユーザーは無変化）。
 */

export interface AppearanceSettings {
  /** プリセット名。未設定 or "default" は globals.css 既定 */
  preset?: string;
  /** 保存した配色の組。明暗はシステムの指定または preset で選ぶ。 */
  themeId?: string;
  /** 背景色の個別上書き（#rrggbb）。空/未設定でプリセット値 */
  bg?: string;
  /** アクセント色の個別上書き（#rrggbb） */
  accent?: string;
  /**
   * 明暗（2026-12-13 段1）。"system" のときだけ OS の明暗に合わせて default／dark を選ぶ。
   * 🚨 無い（古い保存）ときは preset をそのまま使う＝今までの見え方を変えない（Codex の見直し R2）
   */
  mode?: "system";
  /** 文字と背景の差を大きくする（7:1 以上）。 */
  contrast?: "normal" | "high";
  /** 画面の動き（アニメーション）を減らす。 */
  motion?: "normal" | "reduce";
  /** 表示だけ白黒にする。元の配色・添付や書き出す画像は変えない。 */
  grayscale?: boolean;
  /** 文字の大きさ（画面全体の拡大。0.9〜1.3・既定 1）。無いときは今までどおり 1 */
  textScale?: number;
}

/** 選べる文字の大きさ（90%〜130%） */
export const TEXT_SCALES = [0.9, 1, 1.1, 1.2, 1.3] as const;

/** 保存されていた値を、選べる大きさのうち一番近いものにそろえる（壊れた値・範囲外は 1 か端に寄せる） */
export function normalizeTextScale(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 1;
  let best: number = TEXT_SCALES[0];
  for (const s of TEXT_SCALES) if (Math.abs(s - v) < Math.abs(best - v)) best = s;
  return best;
}

/** この窓に当て終わった拡大（同じ値で何度も呼ばない）。NaN＝当たっているか分からない（次は必ず呼ぶ） */
let appliedScale = 1;
/** 最後に頼んだ拡大（遅れて返ってきた古い結果で上書きしない） */
let wantedScale = 1;

/** 画面全体を拡大する。OS の拡大と同じ仕組みなので、ターミナルの文字やマウスの位置もずれない（Tauri の中だけ・窓ごと） */
export function applyTextScale(scale: number): void {
  if (!isTauri()) return;
  wantedScale = scale;
  if (scale === appliedScale) return;
  appliedScale = Number.NaN;
  void import("@tauri-apps/api/webview")
    .then(({ getCurrentWebview }) => getCurrentWebview().setZoom(scale))
    .then(() => {
      if (wantedScale === scale) appliedScale = scale;
    })
    .catch(() => {
      // 拡大できなかった（古い版の許可など）：当たっているか分からないので、次に同じ値を選んでもまた試す
      appliedScale = Number.NaN;
    });
}

export type Vars = {
  bg: string;
  surface: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  accentSoft: string;
};

/** globals.css の既定値（preset=default の実体） */
const DEFAULT_VARS: Vars = {
  bg: "#ffffff",
  surface: "#fafafa",
  border: "#e5e7eb",
  text: "#111827",
  muted: "#6b7280",
  accent: "#3b82f6",
  accentSoft: "#eff6ff",
};

export interface PresetDef {
  id: string;
  label: string;
  vars: Vars;
}

/** 選べるプリセット（背景カラー“いろいろ”の実体） */
export const APPEARANCE_PRESETS: PresetDef[] = [
  { id: "default", label: "ライト（標準）", vars: DEFAULT_VARS },
  {
    id: "warm",
    label: "セピア（暖色・目に優しい）",
    vars: {
      bg: "#f7f3ec",
      surface: "#efe8db",
      border: "#e0d6c3",
      text: "#3b352b",
      muted: "#8a7f6b",
      accent: "#b4763a",
      accentSoft: "#efe1cf",
    },
  },
  {
    id: "mint",
    label: "ミント（淡い緑）",
    vars: {
      bg: "#f3faf7",
      surface: "#e8f4ef",
      border: "#cfe6dc",
      text: "#15302a",
      muted: "#5d7d72",
      accent: "#0f9d72",
      accentSoft: "#d6f0e6",
    },
  },
  {
    id: "slate",
    label: "スレート（落ち着いた灰青）",
    vars: {
      bg: "#f4f6f8",
      surface: "#e9edf2",
      border: "#d4dbe3",
      text: "#1f2a37",
      muted: "#64748b",
      accent: "#2563eb",
      accentSoft: "#dde8fb",
    },
  },
  {
    id: "dark",
    label: "ダーク",
    vars: {
      bg: "#0f1117",
      surface: "#171a21",
      border: "#2a2f3a",
      text: "#e7eaf0",
      muted: "#9aa3b2",
      accent: "#60a5fa",
      accentSoft: "#1e2a45",
    },
  },
  {
    id: "midnight",
    label: "ミッドナイト（濃紺）",
    vars: {
      bg: "#0b1020",
      surface: "#121830",
      border: "#26304f",
      text: "#e6e9f5",
      muted: "#8b95b5",
      accent: "#7c9cff",
      accentSoft: "#1c2647",
    },
  },
];

export const DEFAULT_APPEARANCE: AppearanceSettings = { preset: "default" };

export function presetVars(id: string | undefined): Vars {
  const p = APPEARANCE_PRESETS.find((x) => x.id === (id || "default"));
  return p ? p.vars : DEFAULT_VARS;
}

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

// 標準の会話だけは、設定画面と地の色・アクセントが違う。
const CHAT_DEFAULT = { bg: "#f3f7f4", accent: "#256147", rail: "#e1ece6", text: "#382b38" };

function color(value: unknown) {
  return typeof value === "string" && HEX.test(value) ? value : undefined;
}

function defaultChatPalette(a: AppearanceSettings | undefined) {
  return !a?.themeId && (!a?.preset || a.preset === "default") && !a?.mode && a?.contrast !== "high";
}

export function isStandardChat(a: AppearanceSettings | undefined) {
  return defaultChatPalette(a) && !color(a?.bg);
}

export function chatColors(a: AppearanceSettings | undefined, vars: Vars) {
  return isStandardChat(a)
    ? { bg: CHAT_DEFAULT.bg, accent: color(a?.accent) ?? CHAT_DEFAULT.accent }
    : { bg: vars.bg, accent: vars.accent };
}

export function appearancePreset(a: AppearanceSettings | undefined, prefersDark: boolean) {
  return a?.mode === "system" ? (prefersDark ? "dark" : "default") : a?.preset;
}

export function darkPreference() {
  return typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
}

function minimumContrast(contrast: AppearanceSettings["contrast"]) {
  return contrast === "high" ? 7 : 4.5;
}

export function pickedColor(v: Vars, contrast: AppearanceSettings["contrast"]) {
  return contrastRatio(v.text, v.accentSoft) >= minimumContrast(contrast) ? v.accentSoft : v.surface;
}

/**
 * 外観設定を実画面に反映する。a 未指定なら既定（globals.css）に戻す。
 * SSR 安全（document が無ければ何もしない）。
 */
export function applyAppearance(a: AppearanceSettings | undefined, themes?: ColorTheme[], appearanceContrast?: number): void {
  if (typeof document === "undefined") return;
  const prefersDark = darkPreference()?.matches ?? false;
  const v = resolveVars(a, prefersDark, themes);

  const root = document.documentElement;
  const set = (k: string, val: string) => root.style.setProperty(k, val);
  set("--color-bg", v.bg);
  set("--color-surface", v.surface);
  set("--color-border", v.border);
  set("--color-text", v.text);
  set("--color-muted", v.muted);
  set("--color-accent", v.accent);
  set("--color-accent-soft", v.accentSoft);
  // 表面、選択行、説明の文字色を対で決める。独自の背景色で明暗が逆転した場合も読めるようにする。
  const minimum = minimumContrast(a?.contrast);
  const picked = pickedColor(v, a?.contrast);
  set("--color-picked", picked);
  set("--color-panel", v.bg);
  set("--contrast-end", contrastRatio("#ffffff", v.bg) > contrastRatio("#000000", v.bg) ? "#ffffff" : "#000000");
  const surfaces = [v.bg, v.surface, picked];
  set("--color-secondary-text", readableOnSurfaces(v.muted, surfaces, v.text, minimum));
  set("--color-panel-accent", readableOnSurfaces(v.accent, surfaces, v.text, minimum));

  const chat = chatColors(a, v);
  set("--standard-canvas", CHAT_DEFAULT.bg);
  set("--standard-rail", CHAT_DEFAULT.rail);
  set("--standard-ink", CHAT_DEFAULT.text);
  const soft = isStandardChat(a) && color(a?.accent)
    ? themeVars({ canvas: chat.bg, accent: chat.accent }).accentSoft : undefined;
  const chatSurfaces = soft ? [chat.bg, CHAT_DEFAULT.rail, soft] : surfaces;
  const ink = soft ? CHAT_DEFAULT.text : v.text;
  if (soft) set("--standard-picked", soft);
  else root.style.removeProperty("--standard-picked");
  // 会話は選択色そのまま、担当カードは左欄に70%重ねた色で判定する。
  const standard = isStandardChat(a);
  const tone = a?.contrast === "high" ? 1 : Math.min(100, surfaceValue("appearanceContrast", appearanceContrast)) / 100;
  const rail = mixHex(chat.bg, standard ? CHAT_DEFAULT.rail : v.surface, tone);
  const row = mixHex(chat.bg, standard ? soft ?? "#bad7c9" : picked, tone);
  const corrected = railSelection(rail, row, standard ? CHAT_DEFAULT.text : v.text, minimum);
  root.toggleAttribute("data-rail-marker", !!corrected);
  if (corrected) set("--rail-picked", corrected);
  else root.style.removeProperty("--rail-picked");
  set("--standard-focus", soft ? readableOnSurfaces(chat.accent, chatSurfaces, ink, minimum) : CHAT_DEFAULT.accent);
  // 枠に文字用の補正をかけると中間色の背景で色味が消えるため、枠は 3:1 を確保する。
  if (!a?.themeId && a?.contrast !== "high" && (color(a?.bg) || color(a?.accent))) {
    set("--custom-ring", readableOnSurfaces(chat.accent, chatSurfaces, ink, 3));
  } else root.style.removeProperty("--custom-ring");
  // body 直書きの背景/文字色も追従させる
  set("color-scheme", isDark(v.bg) ? "dark" : "light");
  const preset = appearancePreset(a, prefersDark);
  root.dataset.themeSide = preset === "dark" || preset === "midnight" ? "dark" : "light";
  // いま実際に出ている背景の明暗（独自の背景色でも合う）。明暗で絵を入れ替える所が使う。
  root.dataset.canvasSide = isDark(v.bg) ? "dark" : "light";
  root.dataset.highContrast = String(a?.contrast === "high");
  root.dataset.grayscale = String(a?.grayscale === true);
  root.dataset.motion = a?.motion === "reduce" ? "reduce" : "normal";
  applyTextScale(normalizeTextScale(a?.textScale));
}

/**
 * 色を決める（純粋な関数・試験で確かめる）。重ねる順＝プリセット（または OS の明暗）→ 独自色 → 高いコントラスト。
 */
export function resolveVars(a: AppearanceSettings | undefined, prefersDark: boolean, themes?: ColorTheme[]): Vars {
  const presetId = appearancePreset(a, prefersDark);
  const item = a?.themeId ? readThemes(themes)?.find((theme) => theme.id === a.themeId) : null;
  const side = presetId === "dark" || presetId === "midnight" ? "dark" : "light";
  if (item) return themeVars(item.variants[side], a?.contrast);
  const base = presetVars(presetId);
  const bg = color(a?.bg);
  const accent = color(a?.accent);
  if (bg) return themeVars({
    canvas: bg, accent: accent ?? (defaultChatPalette(a) ? CHAT_DEFAULT.accent : base.accent),
  }, a?.contrast);
  // アクセントだけなら、プリセット固有の面や境界は残す。
  const v = { ...base };
  if (accent) {
    v.accent = accent;
    v.accentSoft = themeVars({ canvas: base.bg, accent }).accentSoft;
  }
  return withContrast(v, a?.contrast);
}

function withContrast(v: Vars, contrast: AppearanceSettings["contrast"]): Vars {
  if (contrast === "high") {
    // 背景に対して差の大きいほう（黒か白）を文字色にする。
    // それでも 7:1 に届かない中間の背景色（例：#808080）は、白か黒に替える（説明の「7:1 以上」を必ず守る）
    const blackFirst = contrastRatio("#000000", v.bg) >= contrastRatio("#ffffff", v.bg);
    v.text = blackFirst ? "#000000" : "#ffffff";
    const plain = blackFirst ? "#ffffff" : "#000000";
    if (contrastRatio(v.text, v.bg) < 7) v.bg = plain;
    if (contrastRatio(v.text, v.surface) < 7) v.surface = v.bg;
    v.muted = blackFirst ? "#1f2937" : "#e5e7eb";
    if (contrastRatio(v.muted, v.bg) < 7 || contrastRatio(v.muted, v.surface) < 7) v.muted = v.text;
    v.border = blackFirst ? "#374151" : "#d1d5db";
    // アクセント（ボタン・印の色）が背景に溶けないように（3:1 以上＝文字以外の部品の目安）。
    // アクセントの上には白い文字が載る所がある（選択中のページの番号など）ので、白い文字とも 4.5:1 以上にする。
    // 両方を満たす青を順に探し、無ければ背景を白か黒に替えて満たす（2026-12-13 監査：白に白・暗い灰色に青で印が消えた）
    const accentOk = (c: string) =>
      contrastRatio(c, v.bg) >= 3 && contrastRatio(c, v.surface) >= 3 && contrastRatio("#ffffff", c) >= 4.5;
    if (!accentOk(v.accent)) {
      const candidates = ["#1d4ed8", "#1e40af", "#2563eb", "#1e3a8a"];
      const found = candidates.find(accentOk);
      if (found) {
        v.accent = found;
      } else {
        // 両方を満たす青が無い中間の背景（例：#505050）。背景を白か黒に替える（文字色は 7:1 のまま保たれる）
        v.bg = plain;
        v.surface = plain;
        v.accent = blackFirst ? "#1d4ed8" : "#2563eb";
      }
    }
  }
  return v;
}

/** 好きな背景を選んでも、見出しや選択行の文字を読める濃さに保つ。 */
export function themeVars({ canvas: bg, accent, ...custom }: ThemeColors, contrast?: AppearanceSettings["contrast"]): Vars {
  const dark = contrastRatio("#ffffff", bg) > contrastRatio("#000000", bg);
  const end = dark ? "#ffffff" : "#000000";
  const from = rgb(bg);
  const tint = (color: string, power: number) => "#" + rgb(color).map((x, i) =>
    Math.round(from[i] * (1 - power) + x * power).toString(16).padStart(2, "0")).join("");
  const readable = (color: string) => contrastRatio(end, color) >= 4.5 ? color : bg;
  const surface = readable(custom.surface ?? tint(end, dark ? 0.055 : 0.03));
  const accentSoft = readable(custom.accentSoft ?? tint(accent, dark ? 0.27 : 0.16));
  const on = [bg, surface, accentSoft];
  const text = readableOnSurfaces(custom.text ?? (dark ? "#e9edf3" : "#1b2432"), on, end, 4.5);
  const muted = readableOnSurfaces(custom.muted ?? (dark ? "#a1acbe" : "#697384"), on, text, 4.5);
  return withContrast({ bg, surface, border: custom.border ?? tint(end, 0.2), text, muted, accent, accentSoft }, contrast);
}

function mixHex(base: string, top: string, fraction: number) {
  const from = rgb(base);
  return "#" + rgb(top).map((n, i) =>
    Math.round(from[i] + (n - from[i]) * fraction).toString(16).padStart(2, "0")).join("");
}

// 背景だけで区別する。文字色へ寄せると読みにくくなる中間色では、逆側へ明るさを動かす。
export function railSelection(rail: string, row: string, ink: string, minimum: number) {
  const card = mixHex(rail, row, 0.7);
  if (Math.min(contrastRatio(row, rail), contrastRatio(card, rail)) >= 1.11) return;
  const shade = mixHex(rail, ink, 0.14);
  if (contrastRatio(shade, ink) >= minimum && contrastRatio(shade, rail) >= 1.11) return shade;
  const away = contrastRatio(ink, "#ffffff") > contrastRatio(ink, "#000000") ? "#ffffff" : "#000000";
  return mixHex(rail, away, 0.25);
}

function rgb(hex: string) {
  const raw = hex.replace(/^#/, "");
  const digits = raw.length === 3 ? raw.replace(/./g, "$&$&") : raw;
  return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
}

// T3 Code の themePalette.ts（mixThemeRgbColors と solveOklchLightness）。
// Copyright (c) 2026 T3 Tools Inc. MIT, THIRD_PARTY_LICENSES/t3code/LICENSE
// ここでは保存形式に合わせ、8ビットのRGBで本文色に近づける最小の割合を探す。
function readableOnSurfaces(base: string, surfaces: string[], text: string, minimum: number): string {
  const passes = (candidate: string) => surfaces.every((bg) => contrastRatio(candidate, bg) >= minimum);
  if (passes(base)) return base;
  const start = rgb(base);
  const target = rgb(text);
  let low = 0;
  let high = 1;
  let result = text;
  for (let step = 0; step < 10; step += 1) {
    const mid = (low + high) / 2;
    const candidate = "#" + start.map((c, i) =>
      Math.round(c + (target[i] - c) * mid).toString(16).padStart(2, "0"),
    ).join("");
    if (passes(candidate)) {
      high = mid;
      result = candidate;
    } else low = mid;
  }
  return result;
}

/** WCAG のコントラスト比（1〜21）。 */
export function contrastRatio(fg: string, bg: string): number {
  const lum = (hex: string) => {
    const ch = rgb(hex).map((n) => n / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

function isDark(hex: string): boolean {
  const [r, g, b] = rgb(hex);
  // 相対輝度ざっくり
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}
