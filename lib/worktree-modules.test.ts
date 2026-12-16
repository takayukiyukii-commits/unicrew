import { expect, it, vi } from "vitest";
import { parseWorktreeChanges, resolveWorktreeSettings } from "./project-worktree";
import { sameWorktreeSelection } from "./worktree-origin";
import { moduleMode, moduleResult, prepareModules, type ModulePlan } from "./worktree-modules";
import { applyResets, plannedResets } from "./settings-registry";
import { searchSettings } from "./settings-search";
import { loadSettings } from "./storage";

const plan: ModulePlan = { present: true, location: "a".repeat(64), head: "b".repeat(40) };
function actions() {
  return {
    read: vi.fn(async () => plan),
    current: vi.fn(() => true),
    confirm: vi.fn(() => true),
  };
}

it("共通で入れ子を選んでも個別の指定を優先する。初期値と不明な値では取得しない", () => {
  const shared = { ...loadSettings(), worktreeSubmodules: "recursive" as const };
  expect(moduleMode(loadSettings())).toBe("none");
  expect(moduleMode(applyResets(shared, plannedResets(shared, "worktrees")))).toBe("none");
  expect(moduleMode({ worktreeSubmodules: "other" as never })).toBe("none");
  for (const option of ["none", "recursive", "top-level"] as const) {
    const value = resolveWorktreeSettings(shared, parseWorktreeChanges(JSON.stringify({ worktreeSubmodules: option })));
    expect(value?.worktreeSubmodules).toBe(option);
    expect(sameWorktreeSelection(value, shared, { prefix: "unicrew" })).toBe(option === "recursive");
  }
  expect(parseWorktreeChanges('{"worktreeSubmodules":"yes"}')).toBeNull();
  for (const q of ["サブモジュール", "submodules", "recursive"]) {
    const matches = searchSettings(q, () => []).map((s) => s.def.id);
    expect(matches).toContain("projectWorktrees");
    expect(matches).toContain("worktreeSubmodules");
  }
});

it("取得しないときは検査もしない。設定ファイルがなければ確認なしで開始位置を保持", async () => {
  const calls = actions();
  expect(await prepareModules("none", plan.head, calls)).toBeUndefined();
  expect(calls.read).not.toHaveBeenCalled();
  const empty = { ...plan, present: false };
  calls.read.mockResolvedValue(empty);
  const req = await prepareModules("recursive", plan.head, calls);
  expect(req).toEqual({ plan: empty, mode: "recursive" });
  expect(calls.confirm).not.toHaveBeenCalled();
  expect(moduleResult(req!)).toBeUndefined();
});

it("本人に範囲とコミットを示し、取り消したときは作成しない", async () => {
  const calls = actions();
  calls.confirm.mockReturnValueOnce(false);
  expect(await prepareModules("top-level", plan.head, calls)).toBeNull();
  expect(calls.confirm).toHaveBeenCalledWith("top-level", plan.head);
  const request = await prepareModules("recursive", plan.head, calls);
  expect(request).toEqual({ plan, mode: "recursive" });
  expect(calls.confirm).toHaveBeenLastCalledWith("recursive", plan.head);
});

it("確認中の設定変更と、取得したコミットや作業場所の異常は拒否", async () => {
  for (let n = 0; n < 3; n++) {
    const calls = actions();
    let i = 0;
    calls.current.mockImplementation(() => i++ !== n);
    await expect(prepareModules("top-level", plan.head, calls)).rejects.toThrow("WORKTREE_MODULES_CHANGED");
    expect(calls.confirm).toHaveBeenCalledTimes(n === 2 ? 1 : 0);
  }
  for (const raw of [{ ...plan, location: "other" }, { ...plan, head: "a".repeat(40) }, { ...plan, head: "unknown" }]) {
    const calls = actions();
    calls.read.mockResolvedValue(raw);
    await expect(prepareModules("recursive", plan.head, calls)).rejects.toThrow("WORKTREE_MODULES_CHANGED");
    expect(calls.confirm).not.toHaveBeenCalled();
  }
});

it("一部しか準備できていない場合に、予定を自動で動かすための成功扱いはしない", () => {
  const req = { mode: "recursive" as const, plan };
  expect(moduleResult(req, { mode: "recursive", complete: true })?.complete).toBe(true);
  expect(moduleResult(req)?.complete).toBe(false);
  expect(moduleResult(req, { mode: "top-level", complete: true })?.complete).toBe(false);
  expect(moduleResult(req, { mode: "recursive", complete: false })?.complete).toBe(false);
});
