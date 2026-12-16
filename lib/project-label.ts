import { validTitle } from "./office/thread-title";
import { catalogRaw, nameProject, parseCatalog, savedProject } from "./project-catalog";
import { sameProjectTarget, type ProjectTarget } from "./project-preferences";
import type { Office } from "./office/types";

// 表示名はプロジェクトの一覧（project-catalog.ts）に持つ。権限や作業場所の判定には使わない。
export function parseProjectLabel(raw: string | null | undefined): { label?: string } | null {
  if (raw === null) return {};
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (Object.keys(value).length === 0) return {};
    if (Object.keys(value).length !== 1 || !("label" in value) || typeof value.label !== "string" ||
        validTitle(value.label) !== value.label) return null;
    return { label: value.label };
  } catch { return null; }
}

/** 名前の欄だけを、変わったか比べられる文字で返す。未設定は null、一覧が読めなければ空文字。 */
export function labelRaw(root: string | null) {
  const raw = catalogRaw();
  if (raw === undefined) return undefined;
  const list = parseCatalog(raw);
  if (!list) return "";
  const name = savedProject(root, list)?.name;
  return name ? JSON.stringify({ label: name }) : null;
}

export function projectLabel(root: string | null) {
  return parseProjectLabel(labelRaw(root))?.label;
}

export function saveProjectLabel(target: ProjectTarget, offices: Office[], before: string | null | undefined, label?: string) {
  if (!sameProjectTarget(target, offices)) return "missing";
  if (!parseProjectLabel(before)) return "invalid";
  if (labelRaw(target.root) !== before) return "conflict";
  return nameProject(target.root, label);
}
