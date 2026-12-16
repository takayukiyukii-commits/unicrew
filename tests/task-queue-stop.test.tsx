import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TaskQueuePanel } from "@/components/TaskQueuePanel";
import { makeQueuedTask, saveTaskQueue } from "@/lib/task-queue";

let box: HTMLDivElement, root: ReturnType<typeof createRoot>;
const run = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  localStorage.clear();
  run.mockClear();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const show = async (threadId: string | null, userStops: number) => {
  await act(async () => root.render(threadId && <TaskQueuePanel threadId={threadId} isStreaming={false} onRunTask={run} userStops={userStops} onClose={() => {}} />));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
};
const mark = () => box.querySelector<HTMLInputElement>("input[type=checkbox]")!;

it("止めた後は、閉じて開き直しても、別の会話から戻っても、印を入れるまで次のタスクへ進まない", async () => {
  saveTaskQueue([makeQueuedTask("q", "1"), makeQueuedTask("q", "2")]);
  await show("q", 1);
  expect(mark().checked).toBe(false);
  await show(null, 1);
  await show("q", 1);
  await show("other", 0);
  expect(mark().checked).toBe(true);
  await show("q", 1);
  expect(run).not.toHaveBeenCalled();
  await act(async () => mark().click());
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(run).toHaveBeenCalledWith("1");
  await show(null, 1);
  await show("q", 1);
  expect(mark().checked).toBe(true);
});
it("止めていない会話は、今までどおり自動で進む", async () => {
  saveTaskQueue([makeQueuedTask("n", "1")]);
  await show("n", 0);
  expect(run).toHaveBeenCalledWith("1");
});
