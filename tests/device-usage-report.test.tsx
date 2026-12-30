import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeviceUsage } from "@/components/DeviceUsage";
import { setLocale } from "@/lib/i18n";
import { __resetStoreForTest, PROJECT_RUN, PROJECTS_KEY, saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";

const now = new Date(2026, 11, 30, 9).getTime();
const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/test", now });
let host: HTMLDivElement;
let root: Root;
let hidden = false;
const total = () => host.querySelector("[data-usage-total]")?.textContent ?? "";
const spend = (...input: number[]) => localStorage.setItem(PROJECT_RUN + office.id, JSON.stringify({ officeId: office.id, staff: {},
  history: input.map((n, i) => ({ at: now - 1000 + i, input: n, output: 5, usd: null, provider: "codex" })) }));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now, toFake: ["Date", "setInterval", "clearInterval"] });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  hidden = false;
  localStorage.clear();
  __resetStoreForTest();
  setLocale("ja");
  expect(saveOffices([office])).toBe(true);
  spend(100);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<DeviceUsage />));
  const box = host.querySelector("details")!;
  await act(async () => { box.open = true; box.dispatchEvent(new Event("toggle")); });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("開いている間は、押さなくても数え直す", async () => {
  expect(total()).toContain("入力 100");
  expect(host.textContent).not.toContain("もう一度集計する");
  spend(100, 20);
  await wait(59_000);
  expect(total()).toContain("入力 100");
  await wait(1_000);
  expect(total()).toContain("入力 120");
});

it("窓が隠れている間は読まず、戻ったら待たずに数え直す", async () => {
  hidden = true;
  spend(300);
  await wait(10 * 60_000);
  expect(total()).toContain("入力 100");
  hidden = false;
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(total()).toContain("入力 300");
});

it("途中で一覧を読めなくなっても、前の集計を残し、読めるようになったら替える", async () => {
  const saved = localStorage.getItem(PROJECTS_KEY)!;
  localStorage.setItem(PROJECTS_KEY, "{");
  await wait(60_000);
  expect(total()).toContain("入力 100");
  localStorage.setItem(PROJECTS_KEY, saved);
  spend(7);
  await wait(60_000);
  expect(total()).toContain("入力 7 ");
});
