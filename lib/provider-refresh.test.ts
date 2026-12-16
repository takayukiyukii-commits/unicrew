import { afterEach, expect, it, vi } from "vitest";
import { appliesToInstalled, checkMinutes, providerChecks, scheduleProviderCheck, statusReader, summarizeStatuses } from "./provider-refresh";
import { usableCount } from "./provider-registry";
import { applyResets, plannedResets } from "./settings-registry";
import { searchSettings } from "./settings-search";
import { loadSettings } from "./storage";
import { saveChanges } from "./settings-store";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

it("未指定や壊れた値で短い間隔の繰り返しを始めない。設定を探してその場で保存し、AI の項目だけ戻す", () => {
  for (const value of [undefined, "1", -1, 4, NaN, Infinity, null, {}]) expect(checkMinutes(value)).toBe(5);
  for (const n of [0, 1, 5, 15, 30]) expect(checkMinutes(n)).toBe(n);
  expect(searchSettings("確認間隔", (d) => [d.id])[0].def.id).toBe("providerCheckMinutes");
  const base = loadSettings();
  const saved = saveChanges(base, { ...base, providerCheckMinutes: 0, jobTokenBudget: 10_000 }).settings;
  expect(loadSettings().providerCheckMinutes).toBe(0);
  const plan = plannedResets(saved, "ai");
  expect(plan.map((d) => d.id)).toContain("providerCheckMinutes");
  const next = applyResets(saved, plan);
  expect(next.providerCheckMinutes).toBeUndefined();
  expect(next.jobTokenBudget).toBe(10_000);
});

it("期限前の確認なし。非表示の間に過ぎた回数をためず、戻ったとき一度だけ確かめる", () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const check = vi.fn();
  const stop = scheduleProviderCheck(1, Date.now(), check);
  vi.advanceTimersByTime(59_999);
  expect(check).not.toHaveBeenCalled();
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(600_000);
  expect(check).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(1);
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(60_000);
  expect(check).toHaveBeenCalledTimes(1);
  stop?.();
});

it("切り替えた間隔は前回の確認から数え、閉じた場合と自動確認なしでは起動しない", () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const check = vi.fn();
  const stop = scheduleProviderCheck(1, Date.now() - 59_998, check);
  vi.advanceTimersByTime(2);
  expect(check).toHaveBeenCalledTimes(1);
  stop?.();
  scheduleProviderCheck(0, Date.now(), check);
  scheduleProviderCheck(5, Date.now(), check)?.();
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(600_000);
  expect(check).toHaveBeenCalledTimes(1);
});

it("定期確認は手元だけ。同時の再確認や導入完了は一度にまとめ、失敗後も再試行できる", async () => {
  const flags: boolean[] = [];
  let finish!: () => void;
  const queue = providerChecks(async (versions) => {
    flags.push(versions);
    if (flags.length === 1) await new Promise<void>((resolve) => { finish = resolve; });
    if (flags.length === 3) throw Error("offline");
  });
  const first = queue.local();
  expect(queue.local()).toBe(first);
  expect(queue.refresh()).toBe(first);
  expect(queue.refresh()).toBe(first);
  await Promise.resolve();
  expect(flags).toEqual([false]);
  finish();
  await first;
  expect(flags).toEqual([false, true]);
  await expect(queue.local()).rejects.toThrow("offline");
  await queue.refresh();
  expect(flags).toEqual([false, true, false, true]);
});

it("一覧は詳細で確認できた結果だけを数える。前回のログインや未確認の AI を使える数に入れない", () => {
  const status = { version: "2.1.245", hint: "", installed: true, logged_in: true };
  const gemini = { ...status, logged_in: false, has_api_key_env: true };
  const acp = new Proxy({} as Parameters<typeof summarizeStatuses>[3], { get: () => ({ status: null }) });
  const list = summarizeStatuses(status, null, gemini, acp);
  expect(usableCount(list)).toBe(2);
  expect(list.find((item) => item.id === "codex")?.state).toBe("unknown");
  expect(list.find((item) => item.id === "claude")?.outdatedFeatures).toHaveLength(1);
  expect(usableCount(summarizeStatuses(null, null, { ...gemini, has_api_key_env: false }, acp))).toBe(0);
  // ログインの記録だけでは、使えるとも、ログインし直してとも言わない。
  const record = summarizeStatuses(null, null, { ...gemini, logged_in: true, has_api_key_env: false }, acp);
  expect(record.find((item) => item.id === "gemini")?.state).toBe("installed");
  expect(usableCount(record)).toBe(0);
});

it("ログインの完了が確認中に届いたら、手元の確認だけを改めて行う", async () => {
  const check = vi.fn(async (_versions: boolean) => {});
  const queue = providerChecks(check);
  const active = queue.refresh();
  expect(queue.afterLogin()).toBe(active);
  expect(queue.afterLogin()).toBe(active);
  await active;
  expect(check.mock.calls).toEqual([[true], [false]]);
});

it("最新の手元の版と照合できなければ古い更新ボタンを出さない", () => {
  const info = { name: "Claude", package: "mock", current: "2.1.252", latest: "2.1.260", update_available: true };
  const live = { installed: true, logged_in: true, hint: "", version: "2.1.252 (Claude Code)" };
  expect(appliesToInstalled(info, live)).toBe(true);
  expect(appliesToInstalled(info, { ...live, version: "2.1.260" })).toBe(false);
  expect(appliesToInstalled(info, { ...live, installed: false })).toBe(false);
  expect(appliesToInstalled({ ...info, current: null }, { ...live, version: null })).toBe(false);
});

it("一つだけ応答がないときはその項目だけ時間切れ。返事が来るまで同じ確認を増やさない", async () => {
  vi.useFakeTimers();
  const read = statusReader();
  let release!: (v: number) => void;
  const stuck = vi.fn(() => new Promise<number>((resolve) => { release = resolve; }));
  const first = read("slow", stuck);
  const batch = Promise.allSettled([first, read("fast", async () => 12)]);
  await vi.advanceTimersByTimeAsync(20_000);
  const results = await batch;
  expect(results[0]).toMatchObject({ status: "rejected", reason: Error("PROVIDER_STATUS_TIMEOUT") });
  expect(results[1]).toMatchObject({ status: "fulfilled", value: 12 });
  expect(read("slow", stuck)).toBe(first);
  expect(stuck).toHaveBeenCalledTimes(1);
  release(55);
  await vi.advanceTimersByTimeAsync(1);
  expect(await read("slow", async () => 77)).toBe(77);
  expect(vi.getTimerCount()).toBe(0);
});
