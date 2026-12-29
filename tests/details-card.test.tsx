// 会話の右上のカード。出したままなので、窓をしまっている間に読めなかった分を取りこぼさないか、
// ほかの設定で隠した項目を「出している」ように見せないか。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyRun } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { AppSettings } from "@/lib/types";
import type { OfficeRun } from "@/lib/office/types";
import text from "@/lib/messages/en/chat.json";

vi.mock("@/lib/tauri", async (load) => ({ ...(await load<typeof import("@/lib/tauri")>()), isTauri: () => true,
  workspaceStatus: vi.fn(), resourceSnapshot: vi.fn(async () => null) }));
import { ThreadDetails } from "@/components/office/ThreadDetails";
import { workspaceStatus } from "@/lib/tauri";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "旅", workspace: "D:/work", now: 1 });
const idle = emptyRun(office);
const status = (count: number) => ({ paths: Array.from({ length: count }, (_, i) => ({ path: "a" + i })), truncated: false,
  history: { branch: "main", comparison: null, commits: [] } }) as unknown as Awaited<ReturnType<typeof workspaceStatus>>;
let host: HTMLDivElement, root: Root, hidden: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  localStorage.clear();
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  vi.mocked(workspaceStatus).mockResolvedValue(status(1));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (document as unknown as { hidden?: boolean }).hidden;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const draw = (run: OfficeRun = idle, settings: Partial<AppSettings> = {}) => act(async () => root.render(<div className="crew-main">
  <ThreadDetails office={office} offices={[office]} run={run} settings={settings as AppSettings} openGit={vi.fn()} openTab={vi.fn()} /></div>));
const open = () => act(async () => host.querySelector<HTMLButtonElement>("[data-toggle-details]")!.click());
const later = (ms = 700) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const back = (value: boolean) => act(async () => { hidden = value; document.dispatchEvent(new Event("visibilitychange")); });
const changes = () => host.querySelector("[data-thread-detail=changes]")!.textContent;

it("窓をしまっている間に終わった仕事の変更を、戻ったときに1回だけ読み直す", async () => {
  await draw();
  await open();
  await later();
  expect(workspaceStatus).toHaveBeenCalledTimes(1);
  expect(changes()).toContain("1 item");
  await draw({ ...idle, busy: true });
  await back(true);
  vi.mocked(workspaceStatus).mockResolvedValue(status(3));
  await draw({ ...idle, busy: false });
  await later();
  expect(workspaceStatus).toHaveBeenCalledTimes(1);
  await back(false);
  expect(workspaceStatus).toHaveBeenCalledTimes(2);
  expect(changes()).toContain("3 items");
  // 何も終わっていなければ、窓を出し入れしても読まない。
  await back(true);
  await back(false);
  await later();
  expect(workspaceStatus).toHaveBeenCalledTimes(2);
});

it("ほかの設定で隠した項目は、カードに出さず、項目を選ぶ所でも切れた状態と理由を出す", async () => {
  const settings = { chatHideUsage: true, chatHidePulls: true, chatHideIssues: true, sideTabs: { hidden: ["threads"] } } as Partial<AppSettings>;
  await draw(idle, settings);
  await open();
  for (const key of ["github", "usage", "context", "threads"]) expect(host.querySelector(`[data-thread-detail=${key}]`), key).toBeNull();
  expect(host.querySelector("[data-thread-detail=changes]")).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>("[data-details-customize]")!.click());
  const option = (key: string) => host.querySelector(`[data-detail-option=${key}]`)!;
  for (const [key, shown] of [["github", false], ["usage", false], ["context", false], ["threads", false], ["changes", true], ["branch", true]] as const) {
    const box = option(key).querySelector("input")!;
    expect([box.checked, box.disabled], key).toEqual([shown, !shown]);
    expect(option(key).textContent!.includes(text["threadInfo.off"]), key).toBe(!shown);
  }
  // 片方だけ隠した人には、残りがあるので出している扱いのまま。
  await draw(idle, { chatHidePulls: true });
  expect(option("github").querySelector("input")!.checked).toBe(true);
});
