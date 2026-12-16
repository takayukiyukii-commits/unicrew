import { afterEach, expect, it, vi } from "vitest";
import type { AppSettings } from "./types";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { projectRoot, projectTarget, preferenceKey, subscribePreferences } from "./project-preferences";
import {
  parseWorktreeChanges, projectWorktree, resolveWorktreeSettings, saveWorktreeChanges, worktreeKey, type WorktreeChanges,
} from "./project-worktree";
import { cleanupEnabled, cleanupPlan, stillEligible, type CleanupReview, type Released } from "./worktree-cleanup";
import { plannedResets } from "./settings-registry";
import { searchSettings } from "./settings-search";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "相談", workspace: "D:/One", now: 1 });
const target = projectTarget(office)!;
const key = worktreeKey(target.root)!;
const common: AppSettings = { authMode: "subscription" as const, advancedMode: false, showActivity: true };
const shared = { ...common, worktreeParent: "D:/global", worktreePrefix: "shared",
  worktreeCleanup: { removed: true, merged: true, idleDays: 30 }, autoUpdateDefault: true };
const save = (v: WorktreeChanges, old: string | null = null) => saveWorktreeChanges(target, [office], old, v);
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("別フォルダを往復しても元の保存先と条件を使い、共通・他のプロジェクト・表示の設定を変えない", () => {
  const other = "D:/One/other";
  const tree = { ...office, workspace: other,
    worktree: { source: office.workspace!, branch: "project/new/chat", root: other } };
  const prefs = preferenceKey(office.workspace)!;
  localStorage.setItem(prefs, '{"reviewGuide":true}');
  expect(key).toBe(worktreeKey("d:\\one\\"));
  expect(key).not.toEqual(worktreeKey("D:/one-more"));
  expect(save({ parent: "D:/projects", prefix: "project", idleDays: 7, merged: false, autoUpdateDefault: false })).toBe("saved");
  const actual = projectWorktree(projectRoot(tree), shared)!;
  expect(actual).toEqual({ worktreeSubmodules: "none", worktreeOrigin: false, fastWorktreeCheckout: false, worktreeParent: "D:/projects", worktreePrefix: "project", autoUpdateDefault: false,
    worktreeCleanup: { removed: true, merged: false, idleDays: 7 } });
  expect(projectWorktree(projectRoot(office), shared)).toEqual(actual);
  expect(projectWorktree(other, shared)).toEqual({ ...actual, worktreeParent: "D:/global", worktreePrefix: "shared",
    worktreeCleanup: shared.worktreeCleanup, autoUpdateDefault: true });
  expect(localStorage.getItem(prefs)).toBe('{"reviewGuide":true}');
  expect(shared.worktreePrefix).toBe("shared");
});

it("共通の設定との違いを保つ。保存先の初期値・明示したオフ・項目を戻す・一括で戻す", () => {
  expect(save({ parent: null, prefix: "unicrew", removed: false, merged: false, idleDays: 0 })).toBe("saved");
  const actual = projectWorktree(target.root, shared)!;
  expect(actual.worktreeParent).toBeUndefined();
  expect(actual.worktreePrefix).toBe("unicrew");
  expect(cleanupEnabled(actual.worktreeCleanup)).toBe(false);
  expect(save({ parent: undefined, idleDays: 14 }, localStorage.getItem(key))).toBe("saved");
  expect(projectWorktree(target.root, shared)?.worktreeParent).toBe("D:/global");
  expect(projectWorktree(target.root, shared)?.worktreeCleanup).toEqual({ removed: true, merged: true, idleDays: 14 });
  expect(save({}, localStorage.getItem(key))).toBe("saved");
  expect(localStorage.getItem(key)).toBeNull();
  expect(projectWorktree(target.root, common)?.autoUpdateDefault).toBe(false);
  expect(cleanupEnabled(projectWorktree(target.root, common)?.worktreeCleanup)).toBe(false);
});

it("不明な値や読めない記録では作成、片付け、自動更新に進まない。修復を選んだときだけ控えを残す", () => {
  for (const raw of [undefined, "", "null", '"x"', "[]", '{"parent":false}', '{"parent":"."}', '{"parent":"D:/folder/.."}',
      '{"prefix":"escape/next"}', '{"prefix":"NUL"}', '{"prefix":12}', '{"idleDays":-1}', '{"merged":1}',
      '{"removed":null}', '{"autoUpdateDefault":"true"}', '{"extra":false}', '{"__proto__":{}}']) {
    expect(parseWorktreeChanges(raw)).toBeNull();
  }
  expect(resolveWorktreeSettings(shared, null)).toBeNull();
  const bad = '{"prefix": "x/y"}';
  localStorage.setItem(key, bad);
  expect(projectWorktree(target.root, shared)).toBeNull();
  expect(save({}, bad)).toBe("invalid");
  expect(saveWorktreeChanges(target, [office], bad, { prefix: "other" }, true)).toBe("invalid");
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("full"); });
  expect(saveWorktreeChanges(target, [office], bad, {}, true)).toBe("failed");
  expect(localStorage.getItem(key)).toBe(bad);
  expect(saveWorktreeChanges(target, [office], bad, {}, true)).toBe("saved");
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.length).toBe(1);
  expect(localStorage.key(0)?.startsWith("unicrew.project-worktree-backup.v1.")).toBe(true);
  expect(localStorage.key(0)?.endsWith(key)).toBe(true);
  expect(localStorage.getItem(localStorage.key(0)!)).toBe(bad);
});

it("保存待ちの間に別窓が更新した値と消失・再作成したフォルダを保護。保存失敗時は通知しない", () => {
  const refresh = vi.fn();
  const remove = subscribePreferences(refresh);
  try {
    expect(save({ prefix: "ok" })).toBe("saved");
    const old = localStorage.getItem(key);
    expect(save({ prefix: "new" })).toBe("conflict");
    for (const list of [[], [office, office], [{ ...office, workspace: "D:/moved" }],
      [{ ...office, folderVisit: "moved" }], [{ ...office, createdAt: 33 }]]) {
      expect(saveWorktreeChanges(target, list, old, {})).toBe("missing");
    }
    vi.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(() => { throw new Error("busy"); });
    expect(save({}, old)).toBe("failed");
    expect(localStorage.getItem(key)).toBe(old);
    expect(refresh).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally { remove(); }
});

it("片付けの直前に控えの元フォルダを照合。別の窓で条件を変えた場合は今も候補に入る場合でも止める", () => {
  const pair = { root: "D:/work/task", source: target.root, workspace: "D:/work/task/app", branch: "fix" };
  const record: Released = { target: { id: "task", pair, start: "a", sourceBranch: "main" }, removed: true, releasedAt: 1 };
  const review: CleanupReview = { target: record.target, merged: true, lastChange: 1, head: "b", sourceHead: "c", branch: "main", reason: "" };
  expect(save({ parent: "D:/work", merged: true })).toBe("saved");
  const plan = cleanupPlan(record, common)!;
  expect(plan.parent).toBe("D:/work");
  expect(stillEligible(record, review, plan, common)).toBe(true);
  expect(stillEligible(record, { ...review, reason: "dirty" }, plan, common)).toBe(false);
  const swapped = { ...review, target: { ...record.target, pair: { ...pair, source: "D:/swap" } } };
  expect(stillEligible(record, swapped, plan, common)).toBe(false);
  for (const value of ['{"parent":"D:/work","merged":true,"removed":true}', '{"parent":"D:/moved","merged":true}', 'bad', '{}']) {
    localStorage.setItem(key, value);
    expect(stillEligible(record, review, plan, common)).toBe(false);
  }
});

it("共通のリセットに含めず、日英で絞り込める", () => {
  for (const q of ["プロジェクト 片付け", "プロジェクト 保存先", "project worktree", "project prefix", "project fetch"]) {
    expect(searchSettings(q, () => []).map((h) => h.def.id)).toContain("projectWorktrees");
  }
  expect(plannedResets(shared, "project").map((r) => r.id)).not.toContain("projectWorktrees");
});
