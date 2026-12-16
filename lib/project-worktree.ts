import type { Office } from "./office/types";
import type { AppSettings } from "./types";
import { isModuleMode, moduleMode, type ModuleMode } from "./worktree-modules";
import { isNamingMode, type BranchNaming } from "./worktree-naming";
import { instructions } from "./short-text";
import { validBranchPart } from "./worktree";
import {
  preferenceKey, sectionPreferenceKey, readProjectRaw, saveProjectSection, type ProjectTarget,
} from "./project-preferences";

export const periods = [7, 14, 30, 60, 90];
export type WorktreeChanges = BranchNaming & {
  // 指定なしは共通の保存先。null は本人が選んだアプリの保存先。
  parent?: string | null;
  prefix?: string;
  removed?: boolean;
  merged?: boolean;
  idleDays?: number;
  autoUpdateDefault?: boolean;
  worktreeOrigin?: boolean;
  fastWorktreeCheckout?: boolean;
  worktreeSubmodules?: ModuleMode;
};
type Options = BranchNaming & Pick<AppSettings, "worktreeParent" | "worktreePrefix" | "worktreeCleanup" | "autoUpdateDefault" | "worktreeOrigin" | "fastWorktreeCheckout" | "worktreeSubmodules">;

export function worktreeKey(folder?: string | null) {
  return sectionPreferenceKey(folder, "worktree");
}

export function parseWorktreeChanges(raw: string | null | undefined): WorktreeChanges | null {
  if (raw === null) return {};
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    for (const [key, v] of Object.entries(value)) {
      switch (key) {
        case "parent":
          if (v !== null && (typeof v !== "string" || !preferenceKey(v))) return null;
          break;
        case "worktreeSubmodules":
          if (!isModuleMode(v)) return null;
          break;
        case "branchNamingMode":
          if (!isNamingMode(v)) return null;
          break;
        case "branchNameInstructions":
          if (instructions(v) === null) return null;
          break;
        case "prefix":
          if (typeof v !== "string" || !validBranchPart(v)) return null;
          break;
        case "removed":
        case "merged":
        case "autoUpdateDefault":
        case "worktreeOrigin":
        case "fastWorktreeCheckout":
          if (typeof v !== "boolean") return null;
          break;
        case "idleDays":
          if (v !== 0 && !periods.includes(v)) return null;
          break;
        default: return null;
      }
    }
    return value as WorktreeChanges;
  } catch { return null; }
}

// T3 Code 64fe9a63 packages/shared/src/projectSettings.ts の resolveWorktreeCleanup を
// 片付け条件ごとに共通・個別を選べる形に変更。読めないときは作成・片付け・自動更新を止める。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function resolveWorktreeSettings(settings: Options, local: WorktreeChanges | null): Options | null {
  if (!local) return null;
  const shared = settings.worktreeCleanup;
  return {
    worktreeParent: local.parent === undefined ? settings.worktreeParent : local.parent ?? undefined,
    worktreePrefix: local.prefix ?? settings.worktreePrefix,
    branchNamingMode: local.branchNamingMode ?? settings.branchNamingMode,
    branchNameInstructions: local.branchNameInstructions ?? settings.branchNameInstructions,
    worktreeSubmodules: local.worktreeSubmodules ?? moduleMode(settings),
    fastWorktreeCheckout: local.fastWorktreeCheckout ?? (settings.fastWorktreeCheckout === true),
    worktreeOrigin: local.worktreeOrigin ?? (settings.worktreeOrigin === true),
    worktreeCleanup: {
      removed: local.removed ?? (shared?.removed === true),
      merged: local.merged ?? (shared?.merged === true),
      idleDays: local.idleDays ?? shared?.idleDays ?? 0,
    },
    autoUpdateDefault: local.autoUpdateDefault ?? (settings.autoUpdateDefault === true),
  };
}

export function projectWorktree(folder: string | null, settings: Options) {
  return resolveWorktreeSettings(settings, parseWorktreeChanges(readProjectRaw(worktreeKey(folder))));
}

export function saveWorktreeChanges(target: ProjectTarget, offices: Office[], previous: string | null | undefined,
                                    changes: WorktreeChanges, repair = false) {
  return saveProjectSection("worktree", parseWorktreeChanges, target, offices, previous, changes, repair);
}
