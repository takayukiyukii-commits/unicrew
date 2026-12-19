import type { AppSettings } from "./types";
import type { Office } from "./office/types";
import { handoffPair, withHandoffLock, type WorktreePair } from "./office/handoff";
import { PROJECTS_KEY, isOffice, saveOffices } from "./office/store";
import { storedRoutineRecords } from "./routines";
import { isRoutineTarget } from "./routine-target";
import { withRoutineTurn } from "./routine-delivery";
import { withOnlyWindow } from "./worktree-window";
import { periods, projectWorktree } from "./project-worktree";
import { loadSettings } from "./storage";
import { inspectCleanup, removeCheckedWorktree } from "./tauri";

export type CleanupRules = NonNullable<AppSettings["worktreeCleanup"]>;
export type CleanupTarget = { id: string; folderId?: string; pair: WorktreePair; start: string | null; sourceBranch: string | null };
export type CleanupReview = {
  target: CleanupTarget; head: string; sourceHead: string; branch: string; merged: boolean; lastChange: number;
  reason: "" | "hidden" | "ignored" | "dirty" | "shared" | "operation";
};
export type Released = { target: CleanupTarget; removed: boolean; releasedAt: number };
export { periods };
const prefix = "unicrew.worktreeCleanup.v1.";
const day = 86_400_000;

export function cleanupEnabled(rules?: CleanupRules) {
  return rules?.removed === true || rules?.merged === true || periods.includes(rules?.idleDays ?? 0);
}

// 同じ会話でも、外したフォルダごとに控えを分ける。従来の控えは従来のキーで読む。
function key(entry: Released) { return prefix + (entry.target.folderId ?? entry.target.id); }
function validFolder(target: CleanupTarget) {
  const id = target.folderId;
  return id === undefined || (typeof id === "string" && /^[a-f0-9]{24}$/.test(id) && target.pair.branch.split("/")[1] === id);
}

function prepareRelease(office: Office, removed: boolean, rules: CleanupRules | undefined) {
  const changes: Released[] = [];
  if (cleanupEnabled(rules)) {
    if (office.worktree || office.parkedWorktree) {
      const pair = handoffPair(office);
      if (!pair) throw new Error("CLEANUP_UNKNOWN");
      const { folderId, start, sourceBranch } = office.worktreeStart ?? {};
      const target = { id: office.id, folderId, pair, start: start ?? null, sourceBranch: sourceBranch ?? null };
      if (!validFolder(target)) throw new Error("CLEANUP_UNKNOWN");
      changes.push({ target, removed, releasedAt: Date.now() });
    }
    if (removed) {
      // 先に外したものも、日付は変えずに同じ会話の削除を記録する。
      for (const past of listReleased()) {
        if (past.target.id === office.id && !past.removed && !changes.some((item) => key(item) === key(past))) {
          changes.push({ ...past, removed: true });
        }
      }
    }
  }
  return changes;
}

function writeReleases(changes: Released[], save: () => boolean) {
  const written: { entry: Released; previous: string | null }[] = [];
  try {
    for (const entry of changes) {
      const previous = localStorage.getItem(key(entry));
      if (previous && JSON.parse(previous).target?.id !== entry.target.id) throw new Error("CLEANUP_CHANGED");
      localStorage.setItem(key(entry), JSON.stringify(entry));
      written.push({ entry, previous });
    }
    if (!save()) throw new Error("CLEANUP_STORAGE");
  } catch (error) {
    for (const { entry, previous } of written.reverse()) {
      current(entry);
      if (previous === null) forgetReleased(entry);
      else localStorage.setItem(key(entry), previous);
    }
    throw error;
  }
  return changes[0];
}

export function rememberReleased(office: Office, removed: boolean, rules?: CleanupRules) {
  return writeReleases(prepareRelease(office, removed, rules), () => true);
}

// プロジェクトごとの並び替えだけを許し、別の会話の未保存の編集も保護する。
export function sameConversations(saved: Office[], visible: Office[]) {
  const remaining = new Map(saved.map((o) => [o.id, JSON.stringify(o)]));
  if (remaining.size !== saved.length || saved.length !== visible.length) return false;
  for (const o of visible) {
    if (remaining.get(o.id) !== JSON.stringify(o)) return false;
    remaining.delete(o.id);
  }
  return remaining.size === 0;
}

export function saveAfterRelease(office: Office, removed: boolean, rules: CleanupRules | undefined, next: Office[]) {
  writeReleases(prepareRelease(office, removed, rules), () => saveOffices(next));
}

/** 複数の控えと新しい一覧を一緒に保存する。一覧は最後の1回だけ書き替える。 */
export function saveAfterSelection(removed: {office: Office; rules?: CleanupRules}[], next: Office[]) {
  const changes = removed.flatMap(({office, rules}) => prepareRelease(office, true, rules));
  if (new Set(changes.map(key)).size !== changes.length) throw new Error("CLEANUP_CHANGED");
  writeReleases(changes, () => saveOffices(next));
}

export function listReleased(): Released[] {
  const list: Released[] = [];
  for (let i = 0; i < localStorage.length; ++i) {
    const name = localStorage.key(i);
    if (!name?.startsWith(prefix)) continue;
    const item: Released = JSON.parse(localStorage.getItem(name)!);
    const { id, pair } = item.target;
    if (!validFolder(item.target) || key(item) !== name || !Number.isSafeInteger(item.releasedAt) || item.releasedAt <= 0 ||
        typeof item.removed !== "boolean" || ![id, pair.source, pair.root, pair.workspace, pair.branch]
          .every((s) => typeof s === "string" && s.trim())) throw new Error("CLEANUP_UNKNOWN");
    list.push(item);
  }
  return list.sort((a, b) => b.releasedAt - a.releasedAt);
}

function current(entry: Released) {
  if (localStorage.getItem(key(entry)) !== JSON.stringify(entry)) throw new Error("CLEANUP_CHANGED");
}

export function forgetReleased(entry: Released) {
  current(entry);
  localStorage.removeItem(key(entry));
}

export function matchCleanup(entry: Released, review: CleanupReview, rules: CleanupRules, now = Date.now()) {
  if (review.reason !== "" || entry.releasedAt > now || !Number.isSafeInteger(review.lastChange) || review.lastChange <= 0) return null;
  if (entry.removed && rules.removed === true) return "removed";
  if (review.merged === true && rules.merged === true) return "merged";
  const days = rules.idleDays ?? 0;
  if (periods.includes(days) && now - Math.max(entry.releasedAt, review.lastChange) >= days * day) return "idle";
  return null;
}

// 読み込みに失敗した一覧を「使用中の場所がない」とは扱わない。止めてある予定も保護する。
export function otherFolders(entry: Released, opened?: readonly string[]) {
  current(entry);
  const projects: unknown = JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? "null");
  const routines = storedRoutineRecords();
  if (!opened || !Array.isArray(projects) || !Array.isArray(routines)) throw new Error("CLEANUP_UNKNOWN");
  const paths = new Set<string>();
  const ids = new Set<string>();
  for (const project of projects) {
    if (!Array.isArray(project?.conversations)) throw new Error("CLEANUP_UNKNOWN");
    for (const office of project.conversations) {
      if (!isOffice(office) || ids.has(office.id)) throw new Error("CLEANUP_UNKNOWN");
      ids.add(office.id);
      if (office.workspace) paths.add(office.workspace);
      if (office.worktree || office.parkedWorktree) {
        const pair = handoffPair(office);
        if (!pair) throw new Error("CLEANUP_UNKNOWN");
        if (office.id === entry.target.id || office.id === entry.target.folderId) throw new Error("CLEANUP_BUSY");
        paths.add(pair.root);
        paths.add(pair.source);
      }
    }
  }
  if (opened.some((id) => id === entry.target.id || id === entry.target.folderId || !ids.has(id))) throw new Error("CLEANUP_BUSY");
  for (const row of routines) {
    if (!row?.schedule || typeof row.schedule !== "object" || Array.isArray(row.schedule)) throw new Error("CLEANUP_UNKNOWN");
    if (row.schedule.type !== "fixed" && !("target" in row)) continue;
    if (!isRoutineTarget(row.target)) throw new Error("CLEANUP_UNKNOWN");
    paths.add(row.target.workspace);
    if (row.target.root) paths.add(row.target.root);
  }
  return [...paths];
}

// 控えには元のプロジェクトがある。現在開いている会話の設定を流用しない。
export function cleanupPlan(entry: Released, settings: AppSettings) {
  const current = projectWorktree(entry.target.pair.source, settings);
  if (!current) return null;
  return { parent: current.worktreeParent, rules: current.worktreeCleanup ?? {} };
}
export type CleanupPlan = NonNullable<ReturnType<typeof cleanupPlan>>;

export function stillEligible(entry: Released, review: CleanupReview, plan: CleanupPlan, settings: AppSettings) {
  const now = cleanupPlan(entry, settings);
  if (!now || now.parent !== plan.parent || now.rules.removed !== plan.rules.removed ||
      now.rules.merged !== plan.rules.merged || now.rules.idleDays !== plan.rules.idleDays) return false;
  const a = entry.target, b = review.target;
  return a.id === b.id && a.folderId === b.folderId && a.start === b.start && a.sourceBranch === b.sourceBranch &&
    a.pair.source === b.pair.source && a.pair.root === b.pair.root && a.pair.workspace === b.pair.workspace &&
    a.pair.branch === b.pair.branch && !!matchCleanup(entry, review, now.rules);
}

export function reviewReleased(entry: Released, parent?: string) {
  return withRoutineTurn((opened) => otherFolders(entry, opened))
    .then((paths) => inspectCleanup(parent, entry.target, paths));
}

export async function cleanReleased(entry: Released, review: CleanupReview, plan: CleanupPlan) {
  const remove = async (opened?: readonly string[]) => {
    if (!stillEligible(entry, review, plan, loadSettings())) throw new Error("CLEANUP_CHANGED");
    const others = otherFolders(entry, opened);
    await removeCheckedWorktree(plan.parent, review, others);
    forgetReleased(entry);
  };
  await withOnlyWindow(async () => {
    await withHandoffLock(() => withRoutineTurn(remove));
  });
}
