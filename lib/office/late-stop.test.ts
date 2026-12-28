// @vitest-environment node
/**
 * 停止の確かめが、別の会話を開いている間に届いたとき（2026-12-21・ふだんの会話の切り替えで起きる）。
 * - その会話に戻って最初の操作のときに伝える。開いている別の会話には当てない
 * - 確かめられなかったら「止まったか分からない」として残す
 */
import { afterEach, expect, it, vi } from "vitest";
import { agentStop } from "../tauri";
import { emptyRun } from "./engine";
import { officeSid, OfficeRunner } from "./runner";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { AppSettings } from "../types";
import type { Office, OfficeRun } from "./types";

vi.mock("../tauri", () => ({ isTauri: () => true, agentStop: vi.fn(), forceAgentStop: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}),
  agentStart: vi.fn(), agentSend: vi.fn(async () => {}), steerAgent: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}),
  getApiKeyState: vi.fn(async () => "device"), currentBranch: vi.fn(async () => "main"), checkWorktree: vi.fn(async () => {}), agentModelCatalog: vi.fn(),
  answerConversationTool: vi.fn(async () => {}), resourceSnapshot: vi.fn(async () => ({ cpu_percent: 1, memory_percent: 1, free_bytes: 1 })) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

afterEach(() => { vi.clearAllMocks(); });

function office(name: string): Office {
  return buildOffice({ template: OFFICE_TEMPLATES[0], name, workspace: "D:/work", now: 1 });
}

/** 取り消した仕事で、担当の停止を確かめている最中の会話。 */
function cancelling(o: Office, staffId: string): OfficeRun {
  return { ...emptyRun(o), stopping: [staffId], jobs: [{ id: "job-a", staff: [], at: 1, title: "見出し", state: "cancelled", halted: [staffId] }] };
}

function setup(stop: () => Promise<void>, byHand = false) {
  const a = office("会話A"), b = office("会話B");
  const member = a.staff.find((s) => !s.lead)!;
  const runs = new Map<string, OfficeRun>([[a.id, cancelling(a, member.id)], [b.id, cancelling(b, member.id)]]);
  let open: Office = a;
  const host: import("./runner").RunnerHost = {
    getOffice: () => open, getRun: () => runs.get(open.id)!, setRun: (r) => { runs.set(open.id, r); },
    getLocale: () => "ja", getSettings: () => ({ authMode: "subscription", autoPreview: false } as AppSettings),
  };
  const runner = new OfficeRunner(host);
  vi.mocked(agentStop).mockImplementation(stop);
  const sid = officeSid(a.id, member.id);
  (runner as unknown as { wires: Map<string, string> }).wires.set(sid, "wire-1");
  (runner as unknown as { enqueueStop(s: string, o?: Office): void }).enqueueStop(sid, byHand ? a : undefined);
  return { a, b, member, runs, runner, open: (o: Office) => { open = o; } };
}

const later = () => new Promise((r) => setTimeout(r, 0));

it("別の会話を開いている間に止まったと確かめたら、戻って最初の操作で伝える。開いている会話には当てない", async () => {
  let done!: () => void;
  const w = setup(() => new Promise<void>((r) => { done = r; }));
  await later();
  w.open(w.b);
  done();
  for (let i = 0; i < 5; i++) await later();
  // B には当てない（同じ担当番号で確認待ちでも）
  w.runner.dispatch({ t: "idle_stopped", staffId: "x" });
  expect(w.runs.get(w.b.id)!.stopping).toEqual([w.member.id]);
  expect(w.runs.get(w.a.id)!.stopping).toEqual([w.member.id]);
  // A に戻って最初の操作で伝える：確認待ちが外れ、取り消した仕事は片づく
  w.open(w.a);
  w.runner.dispatch({ t: "idle_stopped", staffId: "x" });
  expect(w.runs.get(w.a.id)!.stopping).toBeUndefined();
  expect(w.runs.get(w.a.id)!.jobs).toBeUndefined();
  // 二度は伝えない
  w.runner.dispatch({ t: "idle_stopped", staffId: "x" });
  expect(w.runs.get(w.b.id)!.stopping).toEqual([w.member.id]);
});

it("別の会話を開いている間に、止まったと確かめられなかったら、戻ったとき「止まったか分からない」として残す", async () => {
  let fail!: (e: Error) => void;
  const w = setup(() => new Promise<void>((_, rej) => { fail = rej; }));
  await later();
  w.open(w.b);
  fail(new Error("確かめられない"));
  for (let i = 0; i < 5; i++) await later();
  w.open(w.a);
  w.runner.dispatch({ t: "idle_stopped", staffId: "x" });
  const run = w.runs.get(w.a.id)!;
  expect(run.stopping).toBeUndefined();
  expect(run.jobs?.[0]).toMatchObject({ id: "job-a", state: "cancelled", uncertain: true });
  expect(w.runs.get(w.b.id)!.stopping).toEqual([w.member.id]);
});

it("開いている会話で止まったと確かめたら、その場で伝える", async () => {
  const w = setup(async () => {});
  for (let i = 0; i < 5; i++) await later();
  expect(w.runs.get(w.a.id)!.stopping).toBeUndefined();
  expect(w.runs.get(w.b.id)!.stopping).toEqual([w.member.id]);
});

it("別の会話の停止の確かめは、担当ごとに最新の1件、会話は決まった数までしか覚えない", async () => {
  const w = setup(async () => {});
  for (let i = 0; i < 5; i++) await later();
  w.open(w.b);
  const confirm = (w.runner as unknown as { confirmStop(o: string, s: string, ok?: boolean): void }).confirmStop.bind(w.runner);
  const late = (w.runner as unknown as { lateStops: Map<string, { staffId: string; ok: boolean }[]> }).lateStops;
  confirm(w.a.id, w.member.id, false);
  confirm(w.a.id, w.member.id, true);
  expect(late.get(w.a.id)).toEqual([{ staffId: w.member.id, ok: true }]);
  for (let i = 0; i < 30; i++) confirm(`other-${i}`, "s", true);
  expect(late.size).toBeLessThanOrEqual(20);
  expect(late.has("other-29")).toBe(true);
});

it("手で止めて止まったと確かめられなかったら、会話に「止まったか分からない」と伝える", async () => {
  const w = setup(() => Promise.reject(new Error("確かめられない")), true);
  for (let i = 0; i < 5; i++) await later();
  const run = w.runs.get(w.a.id)!;
  expect(run.stopping).toBeUndefined();
  expect(run.jobs?.[0]).toMatchObject({ id: "job-a", state: "cancelled", uncertain: true });
});
