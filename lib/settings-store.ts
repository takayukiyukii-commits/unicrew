/**
 * 設定の即時保存（2026-12-13 段1・設定の計画 順2）。
 *
 * 🚨 変えた末端の項目だけを受け取り、保存されている最新の値に重ねて書く（Codex の見直し R1）。
 *    画面が持っている古い全体を渡さない（別の画面・別の窓で変えた値を古い値に戻してしまう）。
 *    外観は入れ子なので updateAppearance で中を重ねる（浅く重ねると preset・bg・accent が消える）。
 * 🚨 全部の保存をここに集める。storage.ts の saveSettings を画面から直接呼ばない。
 * - 書けなかったとき（容量いっぱい等）は ok:false を返す。画面は値を元に戻して「保存できませんでした」を出す。
 * - 値が undefined の項目は、保存から消す（＝既定に戻る）。
 */
import { readThemes } from "./color-themes";
import type { AppearanceSettings } from "./appearance";
import { loadSettings } from "./storage";
import { mirrorTerminalFontSize } from "./terminal-prefs";
import { clearDeviceDrafts } from "./draft-storage";
import type { AppSettings } from "./types";

const SETTINGS_KEY = "unicrew.settings.v2";

type Listener = (s: AppSettings) => void;
const listeners = new Set<Listener>();

export interface SaveResult {
  ok: boolean;
  /** 保存の後の最新（失敗したときは保存されている今の値） */
  settings: AppSettings;
}

/** 外観以外の項目を変える。 */
export type SettingsPatch = Partial<Omit<AppSettings, "appearance">>;

function readLatest(): AppSettings {
  return loadSettings();
}

function write(next: AppSettings): SaveResult {
  const turnOff=next.rememberDrafts!==true&&readLatest().rememberDrafts===true;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    return { ok: false, settings: readLatest() };
  }
  const cleared=!turnOff || clearDeviceDrafts();
  mirrorTerminalFontSize(next.terminalSize);
  listeners.forEach((fn) => {
    try {
      fn(next);
    } catch {
      /* 1つの画面の失敗で他の画面に知らせが届かなくならないように */
    }
  });
  return { ok: cleared, settings: next };
}

function overlay<T extends object>(base: T, patch: Partial<T>): T {
  const next: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  return next as T;
}

// 別の窓でも使用中の表示・入力の設定だけを同期する。認証・権限などを実行中に切り替えない。
const liveKeys = [
  "appearance",
  "ctrlEnterToSend", "assignmentView", "sideView", "keepWorkspaceVisible", "responseStreamingMode", "previewWidth", "previewZoom", "previewTheme", "fileOpenMode", "preferredEditor",
  "browserLinkTarget", "browserPulls", "browserFloating", "browserProfile", "browserSearchEngine", "browserCustomSearchUrl",
  "browserShowClicks", "browserShowKeys", "androidPreview", "androidProposals",
  "confirmQuit", "confirmThreadArchive", "confirmThreadUnpin", "confirmThreadDelete", "confirmTerminalClose",
  "recordDoneWork", "rememberDrafts", "cliUpdateNotices", "resourceWarnings",
  "timeFormat",
  "chatGrouping", "chatSort", "chatIdleDays", "chatReminders", "chatHiddenTags", "chatRowDetails", "chatHideUsage", "chatHidePulls", "chatHideIssues",
  "chatSettleMerged", "chatKeepPulls", "sideTabs",
  "reviewLayout", "reviewIgnore", "reviewExpand", "reviewColors", "reviewAuto", "worktreeParent",
  "worktreePrefix", "worktreeCleanup", "worktreeOrigin", "worktreeSubmodules", "providerCheckMinutes", "prWriting", "reviewGuide", "autoUpdateDefault", "workflows",
  "emptyWorkflowLimit", "usageSpent", "limitFallbackModel", "jobTokenBudget", "handoffHint", "idleCompaction",
  "chatWidth", "rightPaneWidths",
  "shortWriter", "titleWriter", "threadTitleInstructions", "changeWriter",
  "branchNamingMode", "branchNameInstructions",
  "gitWritingStyle", "gitWritingInstructions",
  "backgroundActivity", "backgroundGit",
  "ghqCloneLayout",
  "fastWorktreeCheckout",
  "showSkillsInSlashMenu", "followUpBehavior", "parallelJobs", "promptSuggestions",
  "conversationTools", "conversationJson",
  "colorThemes", "appearanceContrast", "glassOpacity", "panelAnimationDurationMs",
  "effortDisplay", "codexWsl",
  "interfaceFont", "interfaceSize", "chatFont", "chatSize", "codeFont", "codeSize", "terminalFont", "terminalSize", "wordWrap", "fontSmoothing",
  "mathRendering", "renderDiagrams", "readerLevel", "readerTitle", "windowCapture", "windowCaptureSound", "windowCaptureTone", "windowCaptureFlash", "windowCaptureMotion", "readAloud", "voiceInput", "voiceServices", "pttTap", "voiceShortcutMode", "voiceMicrophones",
] as const satisfies readonly (keyof AppSettings)[];

export function syncLiveSettings(current: AppSettings, latest: AppSettings): AppSettings {
  const changed = liveKeys.filter((k) => JSON.stringify(current[k]) !== JSON.stringify(latest[k]));
  return changed.length ? overlay(current, Object.fromEntries(changed.map((key) => [key, latest[key]]))) : current;
}

export function updateSettings(patch: SettingsPatch): SaveResult {
  if (typeof window === "undefined") return { ok: false, settings: readLatest() };
  if ("appearance" in (patch as Record<string, unknown>)) {
    // 型で止めているが、念のため（外観の全体を上書きして中の項目を消さない）
    throw new Error("appearance は updateAppearance で変える");
  }
  return write(overlay(readLatest(), patch));
}

export function updateAppearance(patch: Partial<AppearanceSettings>): SaveResult {
  if (typeof window === "undefined") return { ok: false, settings: readLatest() };
  const latest = readLatest();
  const appearance = overlay(latest.appearance ?? {}, patch);
  const next = overlay(latest, { appearance: Object.keys(appearance).length > 0 ? appearance : undefined });
  return write(next);
}

/** 既定に戻す（settings-registry の applyResets で作った全体を書く。ここだけは全体を受け取る）。 */
export function replaceSettingsForReset(next: AppSettings): SaveResult {
  if (typeof window === "undefined") return { ok: false, settings: readLatest() };
  return write(next);
}

/** 保存されたら知らせる。戻り値を呼ぶと止まる。 */
export function subscribeSettings(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 画面が「全体」を返してくる古い作りの所（SettingsModal の onSave）を、変わった項目だけの保存に変える。
 * base＝画面に渡した値、next＝画面が返した値。base と next で違う項目だけを、最新の保存に重ねる（R1）。
 */
export function diffSettings(base: AppSettings, next: AppSettings): { patch: SettingsPatch; appearance: Partial<AppearanceSettings> | null } {
  const patch: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(next)]);
  keys.delete("appearance");
  for (const k of keys) {
    const a = (base as unknown as Record<string, unknown>)[k];
    const b = (next as unknown as Record<string, unknown>)[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) patch[k] = b;
  }
  let appearance: Partial<AppearanceSettings> | null = null;
  const ab = (base.appearance ?? {}) as Record<string, unknown>;
  const an = (next.appearance ?? {}) as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ab), ...Object.keys(an)])) {
    if (JSON.stringify(ab[k]) !== JSON.stringify(an[k])) {
      appearance = appearance ?? {};
      (appearance as Record<string, unknown>)[k] = an[k];
    }
  }
  return { patch: patch as SettingsPatch, appearance };
}

/**
 * diffSettings の結果を保存する。どちらも空なら何もしないで ok。
 * 🚨 外観とそれ以外を1回の書き込みで保存する（2回に分けると、前半だけ保存されたあと元に戻しても、
 *    開いたときの値と比べて「変わっていない」と読み、前半の保存が残ってしまう＝2026-12-13 監査）
 */
export function saveChanges(base: AppSettings, next: AppSettings): SaveResult {
  const { patch, appearance } = diffSettings(base, next);
  if (Object.keys(patch).length === 0 && !appearance) return { ok: true, settings: readLatest() };
  if (typeof window === "undefined") return { ok: false, settings: readLatest() };
  const latest = readLatest();
  for (const key of ["shortWriter", "titleWriter", "changeWriter", "threadTitleInstructions"] as const) {
    if (Object.hasOwn(patch, key) && JSON.stringify(latest[key]) !== JSON.stringify(base[key])) {
      return { ok: false, settings: latest };
    }
  }
  // 辞書は追記と削除を含む。別の窓が更新していれば古い一覧で上書きしない。
  if (Object.hasOwn(patch, "voiceDictionary") &&
      JSON.stringify(latest.voiceDictionary) !== JSON.stringify(base.voiceDictionary)) {
    return { ok: false, settings: latest };
  }
  // 別の窓で編集された一覧を上書きしない。選んだ配色が同時に削除された場合も止める。
  if (Object.hasOwn(patch, "colorThemes") &&
    (JSON.stringify(latest.colorThemes) !== JSON.stringify(base.colorThemes) || !readThemes(patch.colorThemes))) {
    return { ok: false, settings: latest };
  }
  let merged = overlay(latest, patch as Partial<AppSettings>);
  if (appearance?.themeId && !readThemes(merged.colorThemes)?.some((item) => item.id === appearance.themeId)) {
    return { ok: false, settings: latest };
  }
  // 項目の切り替えは別窓の選択を残す。設定全体を戻すときだけ undefined を渡す。
  if (patch.worktreeCleanup) {
    const rules = { ...latest.worktreeCleanup };
    for (const key of ["removed", "merged", "idleDays"] as const) {
      const value = patch.worktreeCleanup[key];
      if (base.worktreeCleanup?.[key] === value) continue;
      if (value === undefined) delete rules[key];
      else Object.assign(rules, { [key]: value });
    }
    merged = overlay(merged, { worktreeCleanup: Object.keys(rules).length ? rules : undefined });
  }
  if (appearance) {
    const a = overlay(latest.appearance ?? {}, appearance);
    merged = overlay(merged, { appearance: Object.keys(a).length > 0 ? a : undefined });
  }
  return write(merged);
}
