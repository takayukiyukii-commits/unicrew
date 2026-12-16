/**
 * 新しい会話の権限。画面での指定は office/new-chat.ts で確かめてから適用する。
 *
 * - 値は ask（毎回聞く）／mostlyAuto（ほぼ全自動）／fullAuto（完全自動）。「指定なし」は値を持たない（undefined）
 * - 決める順：今回だけの指定 → プロジェクト → 共通 → 既定（ask）
 * - 🚨 既定は「毎回聞く」のまま。確認して保存した共通・プロジェクトの指定を新規作成時に再確認する
 * - 🚨 子は親より広くできない（clampToParent）。ここでの「親」は上から決められた上限
 *   （チームの決まりなど）。上限が無いときは狭めない
 */

export type PermissionLevel = "ask" | "mostlyAuto" | "fullAuto";

const RANK: Record<PermissionLevel, number> = { ask: 0, mostlyAuto: 1, fullAuto: 2 };
export const DEFAULT_PERMISSION: PermissionLevel = "ask";

export function isPermissionLevel(v: unknown): v is PermissionLevel {
  return v === "ask" || v === "mostlyAuto" || v === "fullAuto";
}

/** 作業フォルダのパスを鍵にする（区切り・大文字小文字・末尾の区切りをそろえる）。 */
export function projectKey(path: string, opts: { caseInsensitive?: boolean } = {}): string {
  let p = path.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (p.length > 1) p = p.replace(/\/$/, "");
  // Windows のドライブ文字は大文字小文字を区別しない
  p = p.replace(/^([a-zA-Z]):/, (_, d: string) => `${d.toLowerCase()}:`);
  return opts.caseInsensitive ? p.toLowerCase() : p;
}

export interface PermissionSources {
  /** 今回だけの指定 */
  once?: PermissionLevel;
  /** プロジェクトの指定 */
  project?: PermissionLevel;
  /** 共通の指定 */
  global?: PermissionLevel;
  /** 上から決められた上限（無ければ上限なし） */
  ceiling?: PermissionLevel;
}

/** 子を親（上限）より広くしない。 */
export function clampToParent(child: PermissionLevel, parent: PermissionLevel | undefined): PermissionLevel {
  if (!parent) return child;
  return RANK[child] > RANK[parent] ? parent : child;
}

export function resolvePermission(src: PermissionSources): { level: PermissionLevel; from: "once" | "project" | "global" | "default" } {
  const pick = src.once ? { level: src.once, from: "once" as const }
    : src.project ? { level: src.project, from: "project" as const }
    : src.global ? { level: src.global, from: "global" as const }
    : { level: DEFAULT_PERMISSION, from: "default" as const };
  return { level: clampToParent(pick.level, src.ceiling), from: pick.from };
}

/** プロジェクトごとの保存（鍵＝projectKey）。壊れた値は読み飛ばす。 */
export function parseProjectOverrides(raw: string | null): Record<string, PermissionLevel> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
    const out: Record<string, PermissionLevel> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (isPermissionLevel(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}
