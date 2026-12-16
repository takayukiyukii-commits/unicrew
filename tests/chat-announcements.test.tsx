import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ChatAnnouncements } from "@/components/office/ChatAnnouncements";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { emptyRun } from "@/lib/office/engine";
import { loadSettings } from "@/lib/storage";
import { setWorkTitle } from "@/lib/attention";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("前の窓の題名が遅れても、最後の解除で終わる", async () => {
  let finish!: () => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; started(); }));
  const old = setWorkTitle("working", true);
  await ready;
  const approval = setWorkTitle("approval", true);
  const off = setWorkTitle(null, true);
  expect(invoke).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([old, approval, off]);
  expect(invoke.mock.calls).toEqual([
    ["set_work_title", { status: "working", english: true }],
    ["set_work_title", { status: null, english: true }],
  ]);
});

it("作業の読み上げをまとめ、待っている間に別の会話へ移ったら読み残しを捨てる", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((x) => x.id === "site")!,
    name: "資料", workspace: "D:/files", now: 900 });
  const lead = office.staff.find((s) => s.lead)!;
  const other = office.staff.find((s) => !s.lead)!;
  const run = emptyRun(office);
  const settings = { ...loadSettings(), readerLevel: "everything", readerTitle: true } as const;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const draw = async (action?: string, direct = false, active = true) => {
    const now = { ...run, busy: !!action, staff: { ...run.staff, [lead.id]: { ...run.staff[lead.id],
      status: action ? "working" as const : "idle" as const,
      tools: action ? { [action]: { name: action, done: false, error: false, input: { command: "private" } } } : {} } } };
    await act(async () => root.render(<ChatAnnouncements active={active} blocked={false}
      office={office} run={now} direct={direct ? other : null} locale="en" settings={settings} />));
  };
  try {
    await draw();
    const detail = host.querySelector("[data-chat-detail]")!;
    expect(detail.textContent).toBe("");
    await draw("Read");
    expect(detail.textContent).toBe("Reading a file");
    await draw("Bash");
    await draw("Edit");
    vi.advanceTimersByTime(1999);
    expect(detail.textContent).toBe("Reading a file");
    vi.advanceTimersByTime(1);
    expect(detail.textContent).toBe("Editing a file");
    expect(document.title).toBe("Working · UNICREW Beta");
    await draw("Grep");
    await draw("Grep", true);
    expect(detail.textContent).toBe("");
    vi.advanceTimersByTime(2500);
    expect(detail.textContent).toBe("");
    await draw("Grep");
    await draw("Write");
    vi.advanceTimersByTime(7000);
    expect(host.textContent).toBe("");
    const hidden = vi.spyOn(document, "hidden", "get");
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await draw("Read");
    expect(detail.textContent).toBe("");
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(detail.textContent).toBe("");
    await draw("Bash");
    expect(detail.textContent).toBe("Running a command");
    hidden.mockRestore();
    await draw("Grep", false, false);
    expect(document.title).toBe("UNICREW Beta");
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
