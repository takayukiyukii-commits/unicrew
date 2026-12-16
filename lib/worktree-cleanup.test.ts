import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stillEligible, cleanupPlan, cleanupEnabled, forgetReleased, listReleased, matchCleanup, otherFolders, rememberReleased, sameConversations, saveAfterRelease, type CleanupReview } from "./worktree-cleanup";
import { isolatedConversation } from "./office/projects";
import { moveConversation } from "./office/handoff";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { PROJECTS_KEY } from "./office/store";
import { STORAGE_KEY_V2 } from "./routines";
import { applyResets, plannedResets } from "./settings-registry";
import { loadSettings } from "./storage";

const original = buildOffice({ template: OFFICE_TEMPLATES[0], name: "非公開の名前", workspace: "D:/src", now: 1 });
const office = isolatedConversation(original, "abc", "内緒の仕事", {
  path: "D:/out", workspace: "D:/out/sub", branch: "unicrew/abc/chat", start: "a".repeat(40), sourceBranch: "main",
}, 1);
const restored = moveConversation(office, 2);
const day = 86400000;

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() { return data.size; }, key: (i: number) => [...data.keys()][i],
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
});
afterEach(() => vi.unstubAllGlobals());

it("初期状態と無効な日数では控えを作らず、設定を戻しても場所や会話は消さない", () => {
  expect(cleanupEnabled(loadSettings().worktreeCleanup)).toBe(false);
  expect(rememberReleased(office, true)).toBeUndefined();
  expect(rememberReleased(office, true, { idleDays: -1 })).toBeUndefined();
  expect(rememberReleased(original, true, { removed: true })).toBeUndefined();
  expect(listReleased()).toHaveLength(0);
  const entry = rememberReleased(restored, false, { merged: true })!;
  expect(entry.target.pair.workspace).toBe(office.workspace);
  expect(entry.target.sourceBranch).toBe("main");
  expect(JSON.stringify(entry)).not.toContain(office.name);
  const settings = { ...loadSettings(), worktreeCleanup: { merged: true } };
  expect(applyResets(settings, plannedResets(settings, "worktrees")).worktreeCleanup).toBeUndefined();
  expect(listReleased()).toEqual([entry]);
  expect(restored.parkedWorktree).toBeDefined();
});

it("日数は最後の変更と会話から外した日の遅いほうから数え、保護理由があればどの設定でも残す", () => {
  const entry = rememberReleased(office, false, { idleDays: 7 })!;
  const now = entry.releasedAt + day * 7;
  const review: CleanupReview = { target: entry.target, merged: false, branch: "main", head: "a", sourceHead: "b", reason: "", lastChange: 1 };
  expect(matchCleanup(entry, review, { removed: true, merged: true })).toBeNull();
  expect(matchCleanup(entry, review, { idleDays: 7 }, now - 1)).toBeNull();
  expect(matchCleanup(entry, review, { idleDays: 7 }, now)).toBe("idle");
  expect(matchCleanup(entry, { ...review, lastChange: now }, { idleDays: 7 }, now)).toBeNull();
  expect(matchCleanup(entry, { ...review, merged: true }, { merged: true })).toBe("merged");
  for (const reason of ["dirty", "ignored", "hidden", "shared", "operation"] as const) {
    expect(matchCleanup({ ...entry, removed: true }, { ...review, merged: true, reason },
      { removed: true, merged: true, idleDays: 7 }, now)).toBeNull();
  }
});

it("保存失敗で会話が残った場合や開いた窓の不一致を拒み、変更された控えを消さない", () => {
  const entry = rememberReleased(office, true, { removed: true })!;
  expect(() => otherFolders(entry, [])).toThrow();
  localStorage.setItem(PROJECTS_KEY, JSON.stringify([{ conversations: [restored] }]));
  expect(() => otherFolders(entry, [])).toThrow("CLEANUP_BUSY");
  localStorage.setItem(PROJECTS_KEY, "[]");
  expect(() => otherFolders(entry, ["abc"])).toThrow();
  expect(() => otherFolders(entry, ["unknown"])).toThrow();
  expect(() => otherFolders(entry)).toThrow();
  const changed = rememberReleased(office, false, { idleDays: 30 })!;
  expect(() => forgetReleased(entry)).toThrow("CLEANUP_CHANGED");
  expect(listReleased()).toEqual([changed]);
  forgetReleased(changed);
  expect(listReleased()).toHaveLength(0);
});

it("停止中の固定の予定も保護し、旧版の毎日の予定を読める。不明な宛先は拒む", () => {
  const entry = rememberReleased(office, true, { removed: true })!;
  localStorage.setItem(PROJECTS_KEY, JSON.stringify([{ conversations: [original] }]));
  const target = { id: "c", name: "c", workspace: "C:/new/path", root: "C:/new", branch: "other" };
  localStorage.setItem(STORAGE_KEY_V2, JSON.stringify([{ schedule: { hour: 1, minute: 0 } },
    { enabled: false, target, schedule: { type: "fixed" } }]));
  expect(otherFolders(entry, [original.id])).toEqual(["D:/src", "C:/new/path", "C:/new"]);
  localStorage.setItem(STORAGE_KEY_V2, JSON.stringify([{ schedule: { type: "fixed" } }]));
  expect(() => otherFolders(entry, [])).toThrow();
  localStorage.setItem(PROJECTS_KEY, "{");
  expect(() => otherFolders(entry, [])).toThrow();
});

it("会話を外した後の削除は元の日付を保つ。保存できなければ条件を戻す", () => {
  const rules = { removed: true };
  const entry = rememberReleased(restored, false, rules)!;
  const free = { ...restored, parkedWorktree: undefined, worktreeStart: undefined };
  const write = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    if (key === PROJECTS_KEY) throw new Error("full");
    write(key, value);
  };
  expect(() => saveAfterRelease(free, true, rules, [])).toThrow("CLEANUP_STORAGE");
  expect(listReleased()).toEqual([entry]);
  localStorage.setItem = write;
  saveAfterRelease(free, true, rules, []);
  expect(listReleased()).toEqual([{ ...entry, removed: true }]);
});

it("別の会話の未保存の名前や記録の重複を見逃さず、並び替えだけなら許す", () => {
  const saved = [original, office];
  expect(sameConversations(saved, [office, original])).toBe(true);
  expect(sameConversations(saved, [original, { ...office, name: "保存前" }])).toBe(false);
  expect(sameConversations(saved, [original, original])).toBe(false);
  expect(sameConversations([original, original], [original, original])).toBe(false);
  expect(sameConversations(saved, [office])).toBe(false);
});

it("会話を保ったまま二度作ったフォルダは別々に照合し、保存失敗時に両方の控えを戻す", () => {
  const rules = { removed: true };
  const moved = (folderId: string) => ({
    ...office, id: "old-chat", worktreeStart: { ...office.worktreeStart!, folderId },
    worktree: { ...office.worktree!, root: "D:/" + folderId, branch: "ops/" + folderId + "/chat" },
  });
  const a = moved("1".repeat(24)), b = moved("2".repeat(24));
  const before = [a, b].map((o) => rememberReleased(o, false, rules)!);
  expect(listReleased()).toHaveLength(2);
  const settings = { ...loadSettings(), worktreeCleanup: rules };
  const entry = { ...before[0], removed: true };
  const plan = cleanupPlan(entry, settings)!;
  const review: CleanupReview = { target: entry.target, merged: false, branch: "main", head: "a", sourceHead: "b", reason: "", lastChange: 1 };
  expect(stillEligible(entry, review, plan, settings)).toBe(true);
  expect(stillEligible(entry, { ...review, target: { ...entry.target, folderId: undefined } }, plan, settings)).toBe(false);
  expect(() => rememberReleased({ ...a, worktreeStart: b.worktreeStart }, false, rules)).toThrow("CLEANUP_UNKNOWN");
  const write = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (k === PROJECTS_KEY) throw new Error("full");
    write(k, v);
  };
  const free = { ...original, id: a.id };
  expect(() => saveAfterRelease(free, true, rules, [])).toThrow("CLEANUP_STORAGE");
  expect(listReleased()).toEqual(expect.arrayContaining(before));
  localStorage.setItem = write;
  saveAfterRelease(free, true, rules, []);
  expect(listReleased()).toEqual(expect.arrayContaining(before.map((item) => ({ ...item, removed: true }))));
  forgetReleased(entry);
  expect(listReleased()).toHaveLength(1);
  expect(listReleased()[0].target.folderId).toBe(b.worktreeStart.folderId);
});
