import { afterEach, expect, it, vi } from "vitest";
import { activityChoice, activityPolicy, granted, grantFor, grants, pauseReason, profiles, replaceGrant,
  sameGrant, validSeconds, type Power } from "./background-activity";
import { refreshTrackingBranch, scheduleFetch } from "./background-fetch";
import { scheduleProviderCheck } from "./provider-refresh";
import { plannedResets, applyResets } from "./settings-registry";
import { searchSettings } from "./settings-search";
import { saveChanges } from "./settings-store";
import { loadSettings } from "./storage";
import type { RemoteStart } from "./worktree-origin";

const folder = "D:/旅";
const remote: RemoteStart = { location: "a".repeat(64), remote: "team", current: true,
  branch: "draft", from: { reference: "refs/heads/design", commit: "c".repeat(40) } };
const target = grantFor(folder, remote)!;
const power: Power = { supported: true, battery: false, saving: false, locked: false };
function request() {
  return {
    target, policy: activityPolicy({}),
    power: vi.fn(async (): Promise<Power | null> => power),
    plan: vi.fn(async () => remote),
    current: vi.fn(() => true),
    download: vi.fn(async () => {}),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

it("T3の間隔を使い、AIの自動確認を明示的に止めた場合はその指定が優先", () => {
  const standard = activityPolicy({});
  expect(standard).toMatchObject({ profile: "balanced", seconds: 30, minutes: 5, pauseSaving: true, pauseBattery: false });
  const fast = activityPolicy({ backgroundActivity: { profile: "performance" } });
  expect(fast).toMatchObject({ seconds: 15, minutes: 1, pauseSaving: false, pauseBattery: false });
  const eco = activityPolicy({ backgroundActivity: { profile: "battery-saver" } });
  expect(eco).toMatchObject({ seconds: 0, minutes: 15, pauseSaving: true, pauseBattery: true });
  for (const p of profiles) {
    const config = activityChoice(fast, p);
    expect(activityPolicy({ backgroundActivity: config, providerCheckMinutes: 0 }).minutes).toBe(0);
  }
  expect(activityPolicy({ backgroundActivity: activityChoice(eco, "custom") })).toEqual({ ...eco, profile: "custom" });
  for (const n of [0, 5, 12, 300, 86400]) expect(validSeconds(n)).toBe(true);
  for (const n of ["1", 2, 6.3, 90_000, null, NaN, Infinity, -60]) expect(validSeconds(n)).toBe(false);
  for (const raw of [null, { profile: "custom", seconds: 1 }, { profile: "other" }]) {
    expect(activityPolicy({ backgroundActivity: raw as never }).seconds).toBe(0);
  }
});

it("画面のロック・電源状態不明・省電力では取得しない", async () => {
  const task = request();
  for (const [change, result] of [
    [{ locked: true }, "locked"], [{ locked: null }, "unknown"], [{ saving: true }, "saving"], [{ saving: null }, "unknown"],
  ] as const) {
    task.power.mockResolvedValueOnce({ ...power, ...change });
    expect(await refreshTrackingBranch(task)).toBe(result);
  }
  expect(task.plan).not.toHaveBeenCalled();
  expect(task.download).not.toHaveBeenCalled();
  expect(pauseReason(task.policy, null)).toBe("unknown");
  expect(pauseReason(task.policy, { ...power, battery: true })).toBeUndefined();
  expect(pauseReason({ ...task.policy, pauseBattery: true }, { ...power, battery: true })).toBe("battery");
  expect(pauseReason(task.policy, { ...power, supported: false, locked: null })).toBeUndefined();
});

it("同じ名前の別フォルダ、ブランチ変更、別の接続先、二重の許可を検出する", async () => {
  expect(target).toMatchObject({ local: "design", branch: "draft", remote: "team" });
  const ok = { backgroundGit: [target] };
  expect(granted(ok, folder)).toBe(target);
  expect(granted({ backgroundGit: [target, target] }, folder)).toBeUndefined();
  expect(granted(ok, folder + "/x")).toBeUndefined();
  expect(grants({ backgroundGit: [{ ...target, location: "https://invalid" }] })).toEqual([]);
  expect(replaceGrant(ok, folder)).toBeUndefined();
  const other = { ...target, workspace: "D:/other" };
  expect(replaceGrant(ok, other.workspace, other)).toEqual([target, other]);
  expect(sameGrant(target, other)).toBe(false);
  const task = request();
  for (const changed of [{ remote: "origin" }, { location: "b".repeat(64) }, { branch: "new" }, { current: false },
    { from: { ...remote.from, reference: "refs/heads/DESIGN" } }]) {
    task.plan.mockResolvedValueOnce({ ...remote, ...changed });
    expect(await refreshTrackingBranch(task)).toBe("changed");
  }
  expect(task.download).not.toHaveBeenCalled();
  task.plan.mockResolvedValueOnce({ ...remote, from: { ...remote.from, commit: "d".repeat(40) } });
  expect(await refreshTrackingBranch(task)).toBe("updated");
  expect(task.download).toHaveBeenCalledTimes(1);
});

it("取得先を許可しても間隔を0にすれば起動しない。非表示の間は休み、再表示で1回だけ動く", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const task = request();
  const report = vi.fn();
  expect(scheduleFetch({ ...task, policy: { ...task.policy, seconds: 0 } }, report)).toBeUndefined();
  const stop = scheduleFetch(task, report);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(task.power).not.toHaveBeenCalled();
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(600_000);
  expect(task.download).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(1);
  expect(task.download).toHaveBeenCalledTimes(1);
  task.download.mockRejectedValueOnce("WORKTREE_REMOTE_FETCH");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(report).toHaveBeenLastCalledWith("failed");
  await vi.advanceTimersByTimeAsync(59_000);
  expect(task.download).toHaveBeenCalledTimes(2);
  task.plan.mockResolvedValueOnce({ ...remote, branch: "different" });
  await vi.advanceTimersByTimeAsync(180_000);
  expect(report).toHaveBeenLastCalledWith("changed");
  expect(task.plan).toHaveBeenCalledTimes(3);
  expect(task.download).toHaveBeenCalledTimes(2);
  stop?.();
});

it("取得先の照合中に切り替え・取り消しをしても、遅い応答から取得しない", async () => {
  vi.useFakeTimers();
  const task = request();
  let answer!: (plan: RemoteStart) => void;
  task.plan.mockImplementationOnce(() => new Promise((finish) => { answer = finish; }));
  const report = vi.fn();
  const stop = scheduleFetch(task, report);
  await vi.advanceTimersByTimeAsync(60_000);
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(task.plan).toHaveBeenCalledTimes(1);
  stop?.();
  answer(remote);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(task.download).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
  task.current.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(false);
  expect(await refreshTrackingBranch(task)).toBe("hidden");
  expect(task.download).not.toHaveBeenCalled();
});

it("設定を閉じた後の電源の応答からAIを調べない。省電力解除後に一度だけ調べる", async () => {
  vi.useFakeTimers();
  const check = vi.fn();
  let answer!: (value: boolean) => void;
  const stop = scheduleProviderCheck(1, Date.now(), check, () => new Promise((finish) => { answer = finish; }));
  await vi.advanceTimersByTimeAsync(60_000);
  stop?.();
  answer(true);
  const allow = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const finish = scheduleProviderCheck(1, Date.now(), check, allow);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(check).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(check).toHaveBeenCalledTimes(1);
  finish?.();
});

it("設定は日英で検索でき、背景確認の初期化で取得許可を消し、個別のAI間隔を保つ", () => {
  const base = loadSettings();
  const stored = saveChanges(base, { ...base, backgroundGit: [target], backgroundActivity: { profile: "performance" },
    providerCheckMinutes: 0 });
  expect(stored.ok).toBe(true);
  expect(loadSettings().backgroundGit).toEqual([target]);
  for (const [word, key] of [["Git 自動取得", "backgroundGit"], ["battery profile", "backgroundActivity"],
    ["省電力 間隔", "backgroundActivity"], ["remote fetch", "backgroundGit"]]) {
    expect(searchSettings(word, (d) => [d.id]).some((item) => item.def.id === key)).toBe(true);
  }
  expect(applyResets(stored.settings, plannedResets(stored.settings, "system"))).toEqual({ ...base, providerCheckMinutes: 0 });
});
