import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentStop, forceAgentStop } from "../tauri";
import { currentStops, forceStop, hasPendingStop, STOP_CONFIRM_MS, STOP_GRACE_MS, trackStop, watchStops } from "./session-stop";

vi.mock("../tauri", () => ({ agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}) }));

function hold() {
  let done!: () => void;
  let fail!: () => void;
  const promise = new Promise<void>((resolve, reject) => { done = resolve; fail = () => reject(new Error("stop")); });
  return { promise, done, fail };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  expect(currentStops()).toEqual([]);
});

it("停止の返事と確認が入れ違っても、次の実行に古いボタンは使えない", async () => {
  const first = hold();
  vi.mocked(agentStop).mockReturnValueOnce(first.promise);
  const watch = vi.fn();
  const remove = watchStops(watch);
  trackStop("a", "b", "Codex 1", "original", Promise.resolve());
  await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
  const old = currentStops()[0];
  expect(old.phase).toBe("slow");
  first.done();
  await vi.advanceTimersByTimeAsync(0);
  expect(hasPendingStop("a")).toBe(false);
  remove();
  expect(watch).toHaveBeenCalledTimes(3);
  const next = hold();
  trackStop("a", "b", "Codex 1", "new", next.promise);
  await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
  expect(forceStop(old)).toBe(false);
  expect(forceStop({ ...currentStops()[0] })).toBe(false);
  expect(forceAgentStop).not.toHaveBeenCalled();
  expect(watch).toHaveBeenCalledTimes(3);
  next.done();
  await vi.advanceTimersByTimeAsync(0);
  expect(agentStop).toHaveBeenLastCalledWith("new");
});

it("通常停止の失敗が遅れても、強制停止の重複を防いで確認を待つ", async () => {
  const normal = hold();
  const force = hold();
  vi.mocked(agentStop).mockReturnValueOnce(normal.promise);
  vi.mocked(forceAgentStop).mockReturnValueOnce(force.promise);
  trackStop("a", "b", "Codex 1", "original", Promise.resolve());
  await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
  expect(forceStop(currentStops()[0])).toBe(true);
  normal.fail();
  await vi.advanceTimersByTimeAsync(1);
  expect(currentStops()[0].phase).toBe("forcing");
  expect(forceStop(currentStops()[0])).toBe(false);
  expect(vi.mocked(forceAgentStop).mock.calls).toEqual([["original"]]);
  force.fail();
  await vi.advanceTimersByTimeAsync(1);
  expect(currentStops()[0].phase).toBe("failed");
  expect(forceStop(currentStops()[0])).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(forceAgentStop).toHaveBeenCalledTimes(2);
});

it("未確認のまま時間がたっても解放せず、後から終了した接続だけを外す", async () => {
  const first = hold();
  const other = hold();
  const force = hold();
  vi.mocked(forceAgentStop).mockReturnValueOnce(force.promise);
  trackStop("a", "b", "Codex 1", "first", first.promise);
  trackStop("a", "c", "Codex 10", "other", other.promise);
  await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
  expect(forceStop(currentStops()[0])).toBe(true);
  await vi.advanceTimersByTimeAsync(STOP_CONFIRM_MS);
  const retry = currentStops()[0];
  expect(retry.phase).toBe("failed");
  expect(hasPendingStop("a")).toBe(true);
  force.done();
  await vi.advanceTimersByTimeAsync(0);
  expect(currentStops().map((s) => s.name)).toEqual(["Codex 10"]);
  expect(hasPendingStop("a")).toBe(true);
  expect(forceStop(retry)).toBe(false);
  first.done();
  other.done();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.mocked(agentStop).mock.calls).toEqual([["other"]]);
  expect(vi.mocked(forceAgentStop).mock.calls).toEqual([["first"]]);
});

it("停止を確かめられなかったら1回だけ失敗を伝え、そのあと強制停止で止まれば止まったと伝える", async () => {
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  const stopped = vi.fn();
  const failed = vi.fn();
  trackStop("a", "b", "Codex 1", "wire", Promise.resolve(), stopped, failed);
  await vi.advanceTimersByTimeAsync(1);
  expect(currentStops()[0].phase).toBe("failed");
  expect(failed).toHaveBeenCalledTimes(1);
  expect(stopped).not.toHaveBeenCalled();
  expect(forceStop(currentStops()[0])).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(failed).toHaveBeenCalledTimes(1);
});
