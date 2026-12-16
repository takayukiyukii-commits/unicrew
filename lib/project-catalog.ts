// T3 Code 64fe9a63 packages/contracts/src/project.ts と apps/server/src/orchestration-v2/ProjectCommands.ts の決まり
// （番号は変わらない・1つのフォルダに生きたプロジェクトは1つ・同じ名前は許す）を、この端末の保存に合わせて作り直した。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { preservePreference } from "./office/preference-repair";
import { validTitle } from "./office/thread-title";
import { preferenceKey, preferencesChanged, preferencesPrefix, readProjectRaw } from "./project-preferences";
import { SHORTCUT_CHANGED, shortcutKey } from "./shortcuts";

/**
 * 名前付きのプロジェクト。会話とは root（フォルダ）で結び付く。AI が働く場所はフォルダで決まるので、
 * 会話の側に番号を二重に持たせて食い違わせない。別フォルダ（worktree）の会話は、元のフォルダのプロジェクトに入る。
 */
export interface SavedProject { id: string; root: string; name?: string; createdAt: number }

// 設定と同じ頭にして、別の窓と同じ窓の両方に変更が届くようにする。
export const catalogKey = preferencesPrefix + "projects";

function validEntry(value: unknown): value is SavedProject {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Partial<SavedProject>;
  return typeof p.id === "string" && !!p.id && typeof p.root === "string" && !!preferenceKey(p.root) &&
    typeof p.createdAt === "number" && Number.isFinite(p.createdAt) && (p.name === undefined || validTitle(p.name) === p.name);
}

let last: { raw: string; list: SavedProject[] | null } | undefined;

/** 読めないときは null。空として上書きしない。 */
export function parseCatalog(raw: string | null | undefined): SavedProject[] | null {
  if (raw === null) return [];
  if (!raw) return null;
  // 会話の行ごとに呼ばれる。中身が同じ間は読み直さない。
  if (last?.raw === raw) return last.list;
  let list: SavedProject[] | null = null;
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && value.every(validEntry) && new Set(value.map((p) => p.id)).size === value.length &&
        new Set(value.map((p) => preferenceKey(p.root))).size === value.length) list = value;
  } catch { /* 読めない */ }
  last = { raw, list };
  return list;
}

export const catalogRaw = () => readProjectRaw(catalogKey);

export function savedProject(root: string | null | undefined, list = parseCatalog(catalogRaw())) {
  const key = preferenceKey(root);
  return key ? list?.find((p) => preferenceKey(p.root) === key) : undefined;
}

type Edit = (list: SavedProject[]) => SavedProject[] | string;

/** 読んで直して書くまでを一度に行う。読めない記録は、元の文字を別の場所に残せたときだけ作り直す。 */
function change(edit: Edit) {
  const raw = catalogRaw();
  if (raw === undefined) return "failed";
  const list = parseCatalog(raw);
  if (!list && !preservePreference(catalogKey, raw!)) return "failed";
  const next = edit(list ?? []);
  if (typeof next === "string") return next;
  if (next === list) return "saved";
  const text = JSON.stringify(next);
  if (!parseCatalog(text)) return "invalid";
  try {
    if (localStorage.getItem(catalogKey) !== raw) return "conflict";
    if (next.length) localStorage.setItem(catalogKey, text);
    else localStorage.removeItem(catalogKey);
  } catch { return "failed"; }
  window.dispatchEvent(new Event(preferencesChanged));
  return "saved";
}

const same = (root: string) => {
  const key = preferenceKey(root);
  return (p: SavedProject) => preferenceKey(p.root) === key;
};

/** フォルダを登録する。もう登録してあれば、番号も名前もそのまま（名前がまだ無いときだけ付ける）。 */
export function registerProject(root: string, name?: string, now = Date.now()) {
  if (!preferenceKey(root)) return "invalid";
  const title = name === undefined ? undefined : validTitle(name) ?? undefined;
  return change((list) => {
    const found = list.find(same(root));
    if (!found) return [...list, { id: crypto.randomUUID(), root, ...(title ? { name: title } : {}), createdAt: now }];
    return title && !found.name ? list.map((p) => p === found ? { ...p, name: title } : p) : list;
  });
}

/** name が無ければフォルダ名の表示に戻す。 */
export function nameProject(root: string, name: string | undefined, now = Date.now()) {
  if (!preferenceKey(root) || (name !== undefined && validTitle(name) !== name)) return "invalid";
  return change((list) => {
    const found = list.find(same(root));
    if (!found) return [...list, { id: crypto.randomUUID(), root, ...(name ? { name } : {}), createdAt: now }];
    const { name: _, ...rest } = found;
    return list.map((p) => p === found ? { ...rest, ...(name ? { name } : {}) } : p);
  });
}

/** 一覧の記録だけを消す。会話とフォルダには触らない。 */
export function forgetProject(root: string) {
  return change((list) => list.some(same(root)) ? list.filter((p) => !same(root)(p)) : list);
}

// 読めない記録はそのまま写す。使う側が「読めない」と知らせて、勝手には始めない。
function askAgain(value: string) {
  try {
    const start = JSON.parse(value) as Record<string, unknown>;
    return "permission" in start ? JSON.stringify({ ...start, permission: "ask" }) : value;
  } catch { return value; }
}

/**
 * フォルダごとの設定とキー割り当てを新しい場所にも写す。新しい場所にある設定は上書きしない。
 * 新しい会話の許可は「毎回聞く」にして写す。消すと共通の設定が効き、前より広い許可になることがある。
 */
export function copyProjectPreferences(from: string, to: string) {
  const a = preferenceKey(from)?.slice(preferencesPrefix.length);
  const b = preferenceKey(to)?.slice(preferencesPrefix.length);
  if (!a || !b || a === b) return;
  const copy = (key: string, target: string, starting = false) => {
    try {
      const value = localStorage.getItem(key);
      if (value === null || localStorage.getItem(target) !== null) return;
      localStorage.setItem(target, starting ? askAgain(value) : value);
    } catch (error) { console.warn("プロジェクトの設定を写せませんでした", error); }
  };
  let keys: string[] = [];
  try { keys = Object.keys(localStorage); } catch { /* 保存を使えない */ }
  for (const key of keys) {
    if (!key.startsWith(preferencesPrefix) || !key.endsWith(a)) continue;
    const head = key.slice(preferencesPrefix.length, -a.length);
    copy(key, preferencesPrefix + head + b, head === "newChat.");
  }
  for (const system of ["pc", "mac"] as const) copy(shortcutKey(system, from), shortcutKey(system, to));
  window.dispatchEvent(new Event(preferencesChanged));
  window.dispatchEvent(new Event(SHORTCUT_CHANGED));
}

/** 番号と名前を保ったまま、場所だけ替える。 */
export function relocateProject(from: string, to: string, now = Date.now()) {
  if (!preferenceKey(to)) return "invalid";
  return change((list) => {
    if (list.some(same(to)) && preferenceKey(from) !== preferenceKey(to)) return "taken";
    const found = list.find(same(from));
    return found ? list.map((p) => p === found ? { ...p, root: to } : p)
      : [...list, { id: crypto.randomUUID(), root: to, createdAt: now }];
  });
}
