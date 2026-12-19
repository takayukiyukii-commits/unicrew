import type { AppSettings } from "./types";
import type { Office } from "./office/types";
import { idleDays } from "./office/organize";
import { projectKey } from "./project-settings";

export const preferencesPrefix = "unicrew.project.preferences.v1.";
export const preferencesChanged = "unicrew:project-preferences";

export function projectRoot(office?: Pick<Office, "workspace" | "worktree"> | null) {
  return office?.worktree?.source ?? office?.workspace ?? null;
}

/** あいまいな相対パスや上の階層には設定を作らない。共有フォルダと同名のローカルのフォルダを分ける。 */
export function preferenceKey(folder?: string | null) {
  if (!folder || typeof folder !== "string" || folder.trim() !== folder || /\p{Cc}/u.test(folder)) return null;
  const unc = /^\\\\[^\\/]+[\\/][^\\/]+/.test(folder);
  const windows = unc || /^[a-z]:[\\/]/i.test(folder);
  if (windows ? /[<>:"|?*]/.test(folder.slice(unc ? 0 : 2)) : (!/^\/[^/]/.test(folder) || folder.includes("\\"))) return null;
  const parts = (windows ? folder.slice(2) : folder).split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === ".." || (windows && /[. ]$/.test(part)))) return null;
  return preferencesPrefix + (unc ? "unc:" : windows ? "windows:" : "posix:") + projectKey(folder, { caseInsensitive: windows });
}

const switchValues = [true, false] as const;
export const projectChoices = {
  chatIdleDays: idleDays,
  chatSettleMerged: switchValues,
  chatKeepPulls: switchValues,
  keepWorkspaceVisible: switchValues,
  responseStreamingMode: ["paragraph", "turn"],
  reviewLayout: ["unified", "split"],
  reviewColors: ["normal", "blueOrange", "purpleGreen", "mono"],
  reviewIgnore: switchValues,
  reviewExpand: switchValues,
  reviewAuto: switchValues,
  prWriting: switchValues,
  reviewGuide: switchValues,
} as const satisfies Partial<Record<keyof AppSettings, readonly unknown[]>>;

export type ProjectChoice = keyof typeof projectChoices;
export type ProjectChanges = { [K in ProjectChoice]?: typeof projectChoices[K][number] };
export const projectKeys = Object.keys(projectChoices) as ProjectChoice[];

export function commonChoice(settings: AppSettings, key: ProjectChoice) {
  const value = projectChoices[key].find((item) => item === settings[key]);
  if (value !== undefined) return value;
  if (key === "chatIdleDays") return 7;
  if (key === "responseStreamingMode") return "paragraph";
  if (key === "reviewLayout") return "unified";
  if (key === "reviewColors") return "normal";
  return key === "chatSettleMerged";
}

export function readProjectRaw(key: string | null) {
  if (!key) return null;
  try { return localStorage.getItem(key); }
  catch { return undefined; }
}

/** 別の版で足した項目も消さないように、読めない時は編集を止める。 */
export function parseProjectChanges(raw: string | null | undefined): ProjectChanges | null {
  if (raw === null) return {};
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    for (const [key, v] of Object.entries(value)) {
      if (!Object.hasOwn(projectChoices, key) || !projectChoices[key as ProjectChoice].some((x) => x === v)) return null;
    }
    return value as ProjectChanges;
  } catch { return null; }
}

// T3 Code 64fe9a63 packages/shared/src/projectSettings.ts の resolveProjectOverrides を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function projectPatch(changes: ProjectChanges | null): Pick<AppSettings, ProjectChoice> {
  const patch: Pick<AppSettings, ProjectChoice> = {};
  if (!changes) return patch;
  for (const key of projectKeys) {
    if (!Object.hasOwn(changes, key)) continue;
    const value = changes[key];
    if (value === undefined) continue;
    // アプリの既定表示を明示した時も、共通の値に戻さず上書きする。
    Object.assign(patch, { [key]: value === "normal" || value === "unified" ? undefined : value });
  }
  return patch;
}

export function projectPreferences(office: Office) {
  return projectPatch(parseProjectChanges(readProjectRaw(preferenceKey(projectRoot(office)))));
}

export function subscribePreferences(refresh: () => void) {
  const check = (e: StorageEvent) => {
    if (!e.key || e.key.startsWith(preferencesPrefix)) refresh();
  };
  window.addEventListener("storage", check);
  window.addEventListener(preferencesChanged, refresh);
  return () => {
    window.removeEventListener("storage", check);
    window.removeEventListener(preferencesChanged, refresh);
  };
}

export type ProjectTarget = Pick<Office, "id" | "createdAt" | "workspace" | "folderVisit"> & { root: string };
export function projectTarget(office: Office): ProjectTarget | undefined {
  const root = projectRoot(office);
  if (!root || !preferenceKey(root)) return;
  const { id, createdAt, workspace, folderVisit } = office;
  return { id, createdAt, workspace, folderVisit, root };
}

export function sameProjectTarget(target: ProjectTarget, offices: Office[]) {
  const matches = offices.filter((o) => o.id === target.id);
  const o = matches[0];
  return matches.length === 1 && o.createdAt === target.createdAt && o.workspace === target.workspace &&
    o.folderVisit === target.folderVisit && projectRoot(o) === target.root && !!preferenceKey(target.root);
}

export function saveProjectChanges(target: ProjectTarget, offices: Office[], previous: string | null | undefined, changes: ProjectChanges) {
  const key = preferenceKey(target.root);
  if (!key || !sameProjectTarget(target, offices)) return "missing";
  if (previous === undefined || !parseProjectChanges(previous)) return "invalid";
  const raw = JSON.stringify(changes);
  if (!parseProjectChanges(raw)) return "invalid";
  try {
    if (localStorage.getItem(key) !== previous) return "conflict";
    if (raw === "{}") localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  } catch { return "failed"; }
  window.dispatchEvent(new Event(preferencesChanged));
  return "saved";
}

// 会話専用の上書きは、同じプロジェクトにある別の会話や複製先に持ち込まない。
export type ToolOffice = Pick<Office, "workspace"|"worktree"> & Partial<Pick<Office,"id"|"createdAt">>;
export type ToolScope = "shared" | "project" | "chat";
export function chatPreferenceHead(id:string) {
  return preferencesPrefix + "chat." + JSON.stringify(id) + ".";
}
export function chatPreferenceKey(target: ProjectTarget | ToolOffice | null | undefined,
                                  kind:"skills"|"mcp-claude"|"mcp-codex") {
  if (!target?.id || !Number.isSafeInteger(target.createdAt)) return null;
  const root = "root" in target ? target.root : projectRoot(target);
  const project = preferenceKey(root);
  return project && chatPreferenceHead(target.id) + JSON.stringify([target.createdAt,project,kind]);
}

type Section = "worktree" | "writer" | "repositories" | "skills" | "mcp-claude" | "mcp-codex" | "mcp-added-claude" | "mcp-added-codex";

export function sectionPreferenceKey(folder: string | null | undefined, section: Section) {
  const key = preferenceKey(folder);
  return key && preferencesPrefix + section + "." + key.slice(preferencesPrefix.length);
}

// 変更する欄の保存時点とプロジェクトを照合する。壊れた記録は明示した復旧時だけ控えを取る。
export function saveProjectSection<T>(section: Section, parse: (raw: string | null | undefined) => T | null,
                                       target: ProjectTarget, offices: Office[], previous: string | null | undefined,
                                       changes: T, repair: boolean) {
  const key = sectionPreferenceKey(target.root, section);
  if (!key || !sameProjectTarget(target, offices)) return "missing";
  const raw = JSON.stringify(changes);
  if (!parse(raw) || previous === undefined) return "invalid";
  const broken = !parse(previous);
  if (broken && (!repair || raw !== "{}" || previous === null)) return "invalid";
  try {
    if (localStorage.getItem(key) !== previous) return "conflict";
    if (broken && previous !== null) {
      const copy = "unicrew.project-" + section + "-backup.v1." + crypto.randomUUID() + "." + key;
      if (localStorage.getItem(copy) !== null) return "failed";
      localStorage.setItem(copy, previous);
      if (localStorage.getItem(copy) !== previous || localStorage.getItem(key) !== previous) return "conflict";
    }
    if (raw === "{}") localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  } catch { return "failed"; }
  window.dispatchEvent(new Event(preferencesChanged));
  return "saved";
}

/** 端末共通の名前一覧も、既存値を確認してから保存する。 */
export function saveSharedSection<T>(key: string, parse: (raw: string | null | undefined) => T | null,
  previous: string | null | undefined, changes: T, repair: boolean) {
  const raw = JSON.stringify(changes);
  if (previous === undefined || !parse(raw)) return "invalid";
  const broken = !parse(previous);
  if (broken && (!repair || raw !== "{}")) return "invalid";
  try {
    if (broken && previous !== null) {
      const backup = "unicrew." + key.slice(preferencesPrefix.length).replace(/\.all$/, "") + "-backup.v1." + crypto.randomUUID();
      if (localStorage.getItem(backup) !== null) return "failed";
      localStorage.setItem(backup, previous);
      if (localStorage.getItem(backup) !== previous) return "failed";
    }
    if (localStorage.getItem(key) !== previous) return "conflict";
    if (raw === "{}") localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  } catch { return "failed"; }
  window.dispatchEvent(new Event(preferencesChanged));
  return "saved";
}
