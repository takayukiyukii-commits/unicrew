import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { arrangement, orderChats } from "./office/conversation-list";
import { reviewOptions } from "./office/line-review";
import { plannedResets } from "./settings-registry";
import { searchSettings } from "./settings-search";
import {
  commonChoice, parseProjectChanges, preferenceKey, projectKeys, projectPatch, projectPreferences, projectTarget,
  readProjectRaw, saveProjectChanges, subscribePreferences, type ProjectChanges,
} from "./project-preferences";

const common = { authMode: "subscription" as const, advancedMode: false, showActivity: true };
const office = buildOffice({ template: OFFICE_TEMPLATES[0], workspace: "D:/one", name: "名前", now: 1 });
const target = projectTarget(office)!;
const key = preferenceKey(office.workspace)!;
const elseWhere = { ...office, workspace: "D:/two", id: "two" };
const tree = { ...office, workspace: "D:/tmp-copy", id: "tree",
  worktree: { root: "D:/tmp-copy", source: office.workspace!, branch: "side" } };
const save = (previous: string | null, changes: ProjectChanges) => saveProjectChanges(target, [office], previous, changes);

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("共通設定とフォルダの変更分", () => {
  it("元のプロジェクトでまとめ、別のフォルダや不確かな場所には適用しない", () => {
    expect(preferenceKey("d:\\ONE\\")).toBe(key);
    expect(preferenceKey("/Users/one")).not.toBe(preferenceKey("/users/one"));
    expect(preferenceKey("\\\\host\\one")).not.toBe(preferenceKey("/host/one"));
    for (const v of [undefined, "", " D:/one", "D:one", "/", "D:/", "//host/one", ".", "../x", "D:/one/..",
      "/tmp\\app", "X:/..\\etc", "D:/one.", "D:/x\nx", "\\\\?\\C:\\one"]) expect(preferenceKey(v)).toBeNull();
    expect(save(null, { reviewIgnore: true })).toBe("saved");
    expect(projectPreferences(office)).toEqual({ reviewIgnore: true });
    expect(projectPreferences(tree)).toEqual(projectPreferences(office));
    expect(projectPreferences(elseWhere)).toEqual({});
    expect(projectPreferences({ ...tree, worktree: undefined })).toEqual({});
  });
  it("共通のオンにオフを優先。明示した初期表示・手動・共通へ戻す操作を区別", () => {
    const shared = { ...common, chatSettleMerged: true, reviewColors: "mono" as const, reviewLayout: "split" as const,
      reviewIgnore: true, reviewExpand: true, chatIdleDays: 3 };
    expect(commonChoice(common, "chatIdleDays")).toBe(7);
    expect(commonChoice(common, "chatSettleMerged")).toBe(true);
    expect(commonChoice({ ...common, chatIdleDays: 0 }, "chatIdleDays")).toBe(0);
    expect(save(null, { reviewLayout: "unified", reviewColors: "normal", chatIdleDays: 0,
      chatSettleMerged: false, reviewIgnore: false })).toBe("saved");
    const result = { ...shared, ...projectPreferences(tree) };
    expect(result.chatIdleDays).toBe(0);
    expect(result.chatSettleMerged).toBe(false);
    expect(reviewOptions(result)).toEqual({ ignoreSpaces: false, expand: true, autoOpen: false });
    expect(save(readProjectRaw(key)!, {})).toBe("saved");
    expect(readProjectRaw(key)).toBeNull();
    expect({ ...shared, ...projectPreferences(tree) }).toEqual(shared);
    expect(projectPatch({ reviewIgnore: undefined })).toEqual({});
  });
  it("一覧は開いている会話に関係なく、それぞれのプロジェクトの日数を使う", () => {
    expect(save(null, { chatIdleDays: 0 })).toBe("saved");
    const day = 86_400_000;
    const rows = orderChats([elseWhere, office, tree], (o) => ({ activity: { latest: 5, messageAt: 5, attention: null },
      revision: arrangement(o), overrides: projectPreferences(o) }), {}, 9 * day, "ja");
    expect(rows.map((it) => it.section)).toEqual(["active", "active", "archived"]);
    expect(rows.at(-1)?.office.id).toBe(elseWhere.id);
  });
  it("会話が消えた、同じ番号で作り直した、別の場所を経由した場合は保存先を変えずに中止", () => {
    for (const list of [[], [elseWhere], [office, office], [{ ...office, createdAt: 2 }], [{ ...office, folderVisit: "v2" }],
      [{ ...office, workspace: "D:/b" }], [{ ...tree, id: office.id }]]) {
      expect(saveProjectChanges(target, list, null, { prWriting: true })).toBe("missing");
    }
    expect(localStorage.length).toBe(0);
  });
  it("別窓の内容・読めない設定・対象外の値を保護し、保存失敗時は変更通知を出さない", () => {
    const refresh = vi.fn();
    const stop = subscribePreferences(refresh);
    try {
      vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("full"); });
      expect(save(null, { reviewExpand: true })).toBe("failed");
      expect(refresh).not.toHaveBeenCalled();
      expect(save(null, { reviewExpand: true })).toBe("saved");
      expect(save(null, { reviewAuto: true })).toBe("conflict");
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(projectPreferences(office)).toEqual({ reviewExpand: true });
      for (const raw of ["null", "[]", "{}", "{", '{"__proto__":true}', '{"authMode":"apikey"}', '{"reviewLayout":false}',
        '{"chatKeepPulls":"false"}', '{"chatIdleDays":2}', '{"reviewColors":"unknown"}']) {
        localStorage.setItem(key, raw);
        if (raw === "{}") { expect(parseProjectChanges(raw)).toEqual({}); continue; }
        expect(parseProjectChanges(raw)).toBeNull();
        expect(save(raw, {})).toBe("invalid");
        expect(localStorage.getItem(key)).toBe(raw);
        expect(projectPreferences(office)).toEqual({});
      }
      window.dispatchEvent(new StorageEvent("storage", { key }));
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally { stop(); }
  });
  it("検索と初期化を共通設定から分ける", () => {
    expect(plannedResets(common, "project")).toEqual([]);
    for (const [q, id] of [["プロジェクト 上書き", "projectOptions"], ["project days", "projectOrganize"],
      ["プロジェクト 差分", "projectReview"]]) expect(searchSettings(q, () => []).map((h) => h.def.id)).toContain(id);
    for (const k of projectKeys) expect(commonChoice(common, k)).toBeDefined();
  });
});
