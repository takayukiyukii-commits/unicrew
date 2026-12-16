import { describe, expect, it, vi } from "vitest";
import { parseWorktreeChanges, resolveWorktreeSettings } from "./project-worktree";
import { prepareRemoteStart, sameWorktreeSelection, startsFromOrigin, type RemoteStart } from "./worktree-origin";
import { loadSettings } from "./storage";
import { applyResets, plannedResets } from "./settings-registry";
import { searchSettings } from "./settings-search";

const from = { reference: "refs/heads/local", commit: "a".repeat(40) };
const selected: RemoteStart = { from, current: false, remote: "team", branch: "shared/日本語", location: "b".repeat(64) };
function operations() {
  return {
    current: vi.fn(() => true),
    read: vi.fn(async () => selected),
    confirm: vi.fn(() => true),
    fetch: vi.fn(async () => "d".repeat(40)),
  };
}

describe("別フォルダをリモートの先頭から始める", () => {
  it("従来はオフ。共通、個別のオフ、今回の選択を分け、通常の会話では接続しない", () => {
    const shared = { ...loadSettings(), worktreeOrigin: true };
    expect(startsFromOrigin(true, loadSettings())).toBe(false);
    expect(startsFromOrigin(true, shared)).toBe(true);
    expect(startsFromOrigin(false, shared, true)).toBe(false);
    const own = resolveWorktreeSettings(shared, { worktreeOrigin: false })!;
    expect(startsFromOrigin(true, own)).toBe(false);
    expect(startsFromOrigin(true, own, true)).toBe(true);
    expect(startsFromOrigin(true, shared, false)).toBe(false);
    expect(parseWorktreeChanges('{"worktreeOrigin":1}')).toBeNull();
    expect(startsFromOrigin(true, applyResets(shared, plannedResets(shared, "worktrees")))).toBe(false);
    for (const q of ["最新", "origin", "remote", "リモート"]) {
      const matches = searchSettings(q, () => []).map((s) => s.def.id);
      expect(matches).toContain("worktreeOrigin");
      expect(matches).toContain("projectWorktrees");
    }
  });

  it("並列展開は任意。共通、プロジェクト、初期化、設定変更中の照合を分ける", () => {
    const original = loadSettings();
    const enabled = { ...original, fastWorktreeCheckout: true };
    expect(resolveWorktreeSettings(original, {})?.fastWorktreeCheckout).toBe(false);
    expect(resolveWorktreeSettings(enabled, {})?.fastWorktreeCheckout).toBe(true);
    expect(resolveWorktreeSettings(enabled, { fastWorktreeCheckout: false })?.fastWorktreeCheckout).toBe(false);
    expect(resolveWorktreeSettings(original, { fastWorktreeCheckout: true })?.fastWorktreeCheckout).toBe(true);
    expect(parseWorktreeChanges('{"fastWorktreeCheckout":true}')).toEqual({ fastWorktreeCheckout: true });
    expect(parseWorktreeChanges('{"fastWorktreeCheckout":"true"}')).toBeNull();
    expect(applyResets(enabled, plannedResets(enabled, "worktrees")).fastWorktreeCheckout).toBeUndefined();
    const options = { prefix: "unicrew", parallelCheckout: false };
    expect(sameWorktreeSelection(enabled, enabled, options)).toBe(true);
    expect(sameWorktreeSelection(original, enabled, options)).toBe(false);
    for (const q of ["並列", "速く", "SSD", "parallel checkout"]) {
      const ids = searchSettings(q, () => []).map((s) => s.def.id);
      expect(ids).toContain("fastWorktreeCheckout");
      expect(ids).toContain("projectWorktrees");
    }
  });

  it("他の窓で決めた指定と作成画面の値が違うと作らない", () => {
    const shown = { worktreeOrigin: true, worktreeParent: "D:/out", worktreePrefix: "docs" };
    const options = { directory: "D:/out", prefix: "docs", fromRemote: false };
    expect(sameWorktreeSelection(shown, shown, options)).toBe(true);
    for (const settings of [null, { ...shown, worktreeOrigin: false },
      { ...shown, worktreeParent: "D:/new" }, { ...shown, worktreePrefix: "app" }]) {
      expect(sameWorktreeSelection(settings, shown, options)).toBe(false);
    }
  });

  it("確認に使った接続先と作成に使う先頭を区別し、確認後に1回だけ取得", async () => {
    const actions = operations();
    expect(await prepareRemoteStart(from, actions)).toEqual({ plan: selected, commit: "d".repeat(40) });
    expect(actions.confirm).toHaveBeenCalledWith(selected);
    expect(actions.fetch).toHaveBeenCalledTimes(1);
    expect(actions.fetch).toHaveBeenCalledWith(selected);
    expect(actions.confirm.mock.invocationCallOrder[0]).toBeLessThan(actions.fetch.mock.invocationCallOrder[0]);
    const current = operations();
    current.read.mockResolvedValue({ ...selected, current: true });
    expect((await prepareRemoteStart(undefined, current))?.plan.from).toEqual(from);
  });

  it("本人が取り消したら取得しない。選んだ枝・先頭・接続先に不明な点があれば確認も出さない", async () => {
    const cancel = operations();
    cancel.confirm.mockReturnValue(false);
    expect(await prepareRemoteStart(from, cancel)).toBeNull();
    expect(cancel.fetch).not.toHaveBeenCalled();
    for (const patch of [{ current: true }, { from: { ...from, reference: "refs/heads/other" } },
      { from: { ...from, commit: "b".repeat(40) } }, { remote: "--x" }, { branch: "topic\u202eabc" }, { location: "" }]) {
      const op = operations();
      op.read.mockResolvedValue({ ...selected, ...patch });
      await expect(prepareRemoteStart(from, op)).rejects.toThrow("WORKTREE_REMOTE_CHANGED");
      expect(op.confirm).not.toHaveBeenCalled();
      expect(op.fetch).not.toHaveBeenCalled();
    }
  });

  it("確認前・確認中・取得中に対象が変わったら、次の作業に進めない", async () => {
    for (let position = 0; position < 4; position++) {
      const op = operations();
      let i = 0;
      op.current.mockImplementation(() => i++ !== position);
      await expect(prepareRemoteStart(from, op)).rejects.toThrow("WORKTREE_REMOTE_CHANGED");
      expect(op.read).toHaveBeenCalledTimes(position === 0 ? 0 : 1);
      expect(op.confirm).toHaveBeenCalledTimes(position < 2 ? 0 : 1);
      expect(op.fetch).toHaveBeenCalledTimes(position < 3 ? 0 : 1);
    }
  });

  it("取得失敗や不明な番号のときに手元の履歴で代用しない", async () => {
    const op = operations();
    op.fetch.mockRejectedValueOnce(new Error("WORKTREE_REMOTE_FETCH")).mockResolvedValueOnce("HEAD");
    await expect(prepareRemoteStart(from, op)).rejects.toThrow("WORKTREE_REMOTE_FETCH");
    await expect(prepareRemoteStart(from, op)).rejects.toThrow("WORKTREE_REMOTE_CHANGED");
  });
});
