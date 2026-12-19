import { officeDraftPrefix } from "../draft-storage";
import { chatPreferenceHead, projectRoot } from "../project-preferences";
import { projectWorktree } from "../project-worktree";
import { loadSettings } from "../storage";
import { sameConversations, saveAfterSelection } from "../worktree-cleanup";
import { listKey, storedActivity } from "./conversation-list";
import { stashKey } from "./stash";
import { OFFICES_KEY, PROJECT_RUN, RUN_PREFIX, loadOffices, savedConversation } from "./store";
import type { Office } from "./types";

export type DeletionReview = {
  offices: Office[];
  records: Map<string, string | null>;
  history: Map<string, string | null>;
};

export const MAX_SELECTION = 20;

/** 確認対象は本文・下書き・会話の設定と一覧の状態。値を記録したり、確認の文に出したりしない。 */
export function reviewSelection(offices: Office[]): DeletionReview {
  if (!offices.length || offices.length > MAX_SELECTION || new Set(offices.map(o => o.id)).size !== offices.length) {
    throw new Error("CLEANUP_SELECTION");
  }
  const records = new Map<string, string | null>();
  const history = new Map<string, string | null>();
  const keys = Object.keys(localStorage);
  records.set(OFFICES_KEY, localStorage.getItem(OFFICES_KEY));
  for (const office of offices) {
    const id = office.id;
    const prefs = chatPreferenceHead(id);
    const prefix = officeDraftPrefix(id);
    const raw = savedConversation(office);
    const state = storedActivity(office);
    if (raw === undefined || state.attention || state.unknown) throw new Error("CLEANUP_BUSY");
    history.set(id, raw);
    for (const key of [PROJECT_RUN + id, RUN_PREFIX + id, listKey(office), stashKey(id),
      ...keys.filter(k => k.startsWith(prefs) || k.startsWith(prefix))]) {
      records.set(key, localStorage.getItem(key));
    }
  }
  return { offices, records, history };
}

export function checkSelection(review: DeletionReview, all: Office[], opened: readonly string[] | undefined,
  current: string, suspended = false) {
  // ほかの窓で開いていないことを確かめられない環境は、一括削除を実行しない。
  if (!opened || !sameConversations(loadOffices(), all)) throw new Error("CLEANUP_CHANGED");
  for (const office of review.offices) {
    if (!all.includes(office) || opened.filter(id => id === office.id).length !== (current === office.id ? 1 : 0)) {
      throw new Error("CLEANUP_BUSY");
    }
  }
  const checked = reviewSelection(review.offices);
  if (checked.records.size !== review.records.size) throw new Error("CLEANUP_CHANGED");
  for (const [key, raw] of review.records) {
    // 起動済みの接続を閉じた会話だけは、呼び出し元でも保存済みの最新版との一致を確認する。
    if (suspended && key === PROJECT_RUN + current) continue;
    if (checked.records.get(key) !== raw) throw new Error("CLEANUP_CHANGED");
  }
  return checked;
}

/** 同じ窓・定期実行・作業場所の保護中に呼ぶ。途中で失敗したら他の窓が更新していない分を逆順に戻す。 */
export function commitSelection(review: DeletionReview, all: Office[]) {
  const ids = new Set(review.offices.map(o => o.id));
  if (review.offices.some(o => !all.includes(o)) || !sameConversations(loadOffices(), all)) throw new Error("CLEANUP_CHANGED");
  const rest = all.filter(o => !ids.has(o.id));
  const settings = loadSettings();
  const removed = review.offices.map(office => ({
    office, rules: projectWorktree(projectRoot(office), settings)?.worktreeCleanup,
  }));
  const before = review.records.get(OFFICES_KEY);
  const legacy: unknown = before === null || before === undefined ? [] : JSON.parse(before);
  if (!Array.isArray(legacy)) throw new Error("CLEANUP_UNKNOWN");
  const keep = legacy.filter(o => !o || typeof o !== "object" || !ids.has(o.id));
  const changed: {key: string; raw: string; next: string | null}[] = [];
  try {
    for (const [key, raw] of review.records) {
      if (localStorage.getItem(key) !== raw) throw new Error("CLEANUP_CHANGED");
      if (raw === null) continue;
      if (key === OFFICES_KEY && keep.length === legacy.length) continue;
      const next = key === OFFICES_KEY ? JSON.stringify(keep) : null;
      if (next === null) localStorage.removeItem(key);
      else localStorage.setItem(key, next);
      changed.push({key, raw, next});
    }
    saveAfterSelection(removed, rest);
  } catch (error) {
    const problems: unknown[] = [];
    for (const {key, raw, next} of changed.reverse()) {
      try {
        if (localStorage.getItem(key) !== next) throw new Error("CLEANUP_CHANGED");
        localStorage.setItem(key, raw);
      } catch (restoreError) { problems.push(restoreError); }
    }
    if (problems.length) throw new AggregateError([error, ...problems], "CLEANUP_RESTORE");
    throw error;
  }
  return rest;
}
