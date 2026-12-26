import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import NoticeHost from "@/components/NoticeHost";
import { dismissNotice, getNotices, MAX_VISIBLE, notify, resetNoticesForTest } from "@/lib/notices";

let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  root = createRoot(document.createElement("div"));
  act(() => root.render(<NoticeHost />));
});
afterEach(() => {
  act(() => root.unmount());
  resetNoticesForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("自動で閉じる知らせが見える間だけ時計を動かし、離席中は時間を減らさない", () => {
  expect(vi.getTimerCount()).toBe(0);
  act(() => {
    for (let i = 0; i < MAX_VISIBLE; i++) notify({ body: "手で閉じる", timeoutMs: null });
    notify({ body: "順番待ち", timeoutMs: 500 });
  });
  expect(vi.getTimerCount()).toBe(0);
  act(() => dismissNotice(getNotices()[0].id));
  expect(vi.getTimerCount()).toBe(1);
  vi.mocked(document.hasFocus).mockReturnValue(false);
  act(() => vi.advanceTimersByTime(1000));
  expect(getNotices().at(-1)?.remainingMs).toBe(500);
  vi.mocked(document.hasFocus).mockReturnValue(true);
  act(() => vi.advanceTimersByTime(500));
  expect(getNotices()).toHaveLength(MAX_VISIBLE - 1);
  expect(vi.getTimerCount()).toBe(0);
});

it("同じ知らせが処理中と完了を行き来しても古い時計を残さない", () => {
  const post = (timeoutMs: number | null) => act(() => {
    notify({ key: "作業", body: "状態", timeoutMs });
  });
  post(500);
  post(null);
  expect(vi.getTimerCount()).toBe(0);
  act(() => vi.advanceTimersByTime(2000));
  post(500);
  act(() => vi.advanceTimersByTime(250));
  expect(getNotices()[0].remainingMs).toBe(250);
  act(() => vi.advanceTimersByTime(250));
  expect(getNotices()).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});
