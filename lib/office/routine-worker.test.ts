import { agentAddress } from "./agents";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deliveryGate } from "../routine-delivery";
import { loadRoutines, markFired, saveRoutines, type Routine } from "../routines";
import { targetOf } from "../routine-target";
import { loadSettings, saveSettings } from "../storage";
import { agentStart, agentSend, agentStop, checkWorktree, getApiKeyState, listenAgentEvents } from "../tauri";
import { backgroundOffice, RoutineWorker } from "./routine-worker";
import { arrangement, revise } from "./conversation-list";
import { listenAttentionActions } from "../attention";
import { OfficeRunner } from "./runner";
import { emptyRun, step } from "./engine";
import { isRunCurrent, loadRun, openRoutineRun, saveOffices, savedResults, saveRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeRun } from "./types";

vi.mock("../tauri", () => ({
  isTauri: () => true, checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}),
  agentStart: vi.fn(), agentSend: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), getApiKeyState: vi.fn(),
}));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

const main = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/source", now: 1 });
const office = { ...main, id: "job", workspace: "D:/job/sub", worktree: { root: "D:/job", source: "D:/source", branch: "team/job/routine" } };
const target = targetOf(office)!;
const item: Routine = { id: "daily", label: "点検", prompt: "確認", target, enabled: true, background: true, createdAt: 1,
  schedule: { type: "daily", hour: 1, minute: 0 } };
const key = "unicrew.projects.run.v1.job";
let worker: RoutineWorker;
const gate = (ids: string[] = []) => deliveryGate(markFired([item], item.id), ids, item);
const start = () => worker.start(target, item.prompt, gate(), loadSettings(), "ja");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { ...navigator, locks: { request: vi.fn(async () => {}) } });
  localStorage.clear();
  saveOffices([main, office]);
  saveRoutines([item]);
  worker = new RoutineWorker(vi.fn(), vi.fn());
});

afterEach(() => {
  worker.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("明示した自動実行だけで、別窓・自動許可・共有の作業先・変更した枝は保留", () => {
  expect(deliveryGate([], undefined, item).background).toBeUndefined();
  expect(deliveryGate([], [], { ...item, background: false }).background).toBeUndefined();
  expect(deliveryGate([], [], item, true).background).toBeUndefined();
  expect(worker.start(target, "点検", gate(["job"]), loadSettings(), "ja")).toBe("severalWindows");
  expect(localStorage.getItem(key)).toBeNull();
  expect(backgroundOffice(target, [office, { ...main, workspace: "d:\\JOB\\other" }])).toBeNull();
  expect(backgroundOffice(target, [{ ...office, autoLevel: "full" }])).toBeNull();
  expect(backgroundOffice({ ...target, branch: "other" }, [office])).toBeNull();
  const old = loadSettings();
  saveSettings({ ...old, authMode: "apikey" });
  expect(worker.start(target, "点検", gate(), old, "ja")).toBe("routineBusy");
  expect(loadRoutines()[0].schedule.lastFiredAt).toBeUndefined();
  expect(agentStart).not.toHaveBeenCalled();
});

it.each([key, "unicrew.routines.v2"])("保存できないと送らず、前の状態を保つ %s", async (blocked) => {
  const original = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (k === blocked) throw new Error("full");
    original.call(this, k, v);
  });
  expect(start()).toBe("recordFailed");
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.id).toBeUndefined();
  expect(localStorage.getItem(key)).toBeNull();
  expect(loadRoutines()[0].schedule.lastFiredAt).toBeUndefined();
  expect(agentSend).not.toHaveBeenCalled();
  expect(agentStart).not.toHaveBeenCalled();
});

it("別窓の作業や質問を開き直した扱いで消さず、保存先が変わったら上書きしない", () => {
  const run = loadRun(office);
  for (const change of [{ busy: true }, { pending: ["予定"] }, { log: [{ id: "q", kind: "question", text: "確認" }] }]) {
    localStorage.setItem(key, JSON.stringify({ ...run, ...change }));
    expect(openRoutineRun(office, "ja")).toBeNull();
  }
  localStorage.setItem(key, JSON.stringify(run));
  const record = openRoutineRun(office, "ja")!;
  localStorage.setItem(key, "changed");
  expect(record.save(run)).toBe(false);
  expect(record.rollback()).toBe(false);
  expect(localStorage.getItem(key)).toBe("changed");
});

it("表示中の会話を変えず開始し、引き継いだ後に子が起動してもこの仕事は定額を保つ", async () => {
  expect(saveRun(loadRun(main))).toBe(true);
  expect(start()).toBe("accepted");
  expect(start()).toBe("routineBusy");
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(savedResults(office.id)[0].state).toBe("running");
  expect(isRunCurrent(main.id)).toBe(true);
  let state: OfficeRun;
  const active = worker.take(office, {
    getOffice: () => office, getRun: () => state, setRun: (next) => { state = next; },
    getLocale: () => "ja", getSettings: () => ({ ...loadSettings(), authMode: "apikey" }),
  })!;
  state = active.run;
  expect(isRunCurrent(office.id)).toBe(true);
  const child = office.staff.find((s) => !s.lead)!;
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  const session_id = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  receive({ kind: "assistant_text", text: "[[依頼:" + agentAddress(child) + "]]調査[[/依頼]]", session_id });
  receive({ kind: "result", subtype: "success", cost_usd: null, usage: null, session_id });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(vi.mocked(agentStart).mock.calls[1][0].authMode).toBe("subscription");
  expect(getApiKeyState).not.toHaveBeenCalled();
  active.runner.dispose();
});

it.each([["返事が終わった", true, {}], ["隠したタグの", false, { chatHiddenTags: ["定期"] }], ["自分で止めた", false, {}]])(
  "裏で%s会話の未読は %s", async (how, unread, hidden) => {
  revise(arrangement(office), { tags: ["定期"], topic: "旅行" });
  expect(worker.start(target, item.prompt, gate(), { ...loadSettings(), ...hidden }, "ja")).toBe("accepted");
  await vi.advanceTimersByTimeAsync(1);
  expect(arrangement(office).value.unread).toBeUndefined();
  if (how === "自分で止めた") worker.stop();
  else {
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    const session_id = vi.mocked(agentStart).mock.calls[0][0].sessionId;
    receive({ kind: "assistant_text", text: "終わりました", session_id });
    receive({ kind: "result", subtype: "success", cost_usd: null, usage: null, session_id });
  }
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.id).toBeUndefined();
  expect(arrangement(office).value).toEqual({ tags: ["定期"], topic: "旅行", ...(unread ? { unread } : {}) });
});

it("別の会話の作業先を変更したら、表示名の違う同じ場所でも裏の仕事を止める", async () => {
  expect(start()).toBe("accepted");
  await vi.advanceTimersByTimeAsync(1);
  expect(checkWorktree).toHaveBeenCalledWith(office.workspace, target.root, target.branch, [main.workspace]);
  const moved = [{ ...main, workspace: "D:/alias" }, office];
  saveOffices(moved);
  vi.mocked(checkWorktree).mockRejectedValueOnce(new Error("WORKTREE_SHARED"));
  worker.check(moved);
  await vi.advanceTimersByTimeAsync(1);
  expect(checkWorktree).toHaveBeenLastCalledWith(office.workspace, target.root, target.branch, ["D:/alias"]);
  expect(agentStop).toHaveBeenCalledOnce();
  expect(worker.id).toBeUndefined();
  expect(savedResults(office.id)[0].state).toBe("stopped");
});

it("全窓へ同じ確認操作が届いても、発行元の新しい会話だけが一度受け取る", async () => {
  const lead = office.staff.find((s) => s.lead)!;
  loadRun(office);
  let run = step(emptyRun(office), office, { t: "boss", text: "点検", at: 1 }).run;
  let current = true;
  const host = {
    getRun: () => run, setRun: (next: OfficeRun) => { run = next; },
    getOffice: () => office, getLocale: () => "ja" as const, getSettings: loadSettings,
    canAnswerNotification: () => current,
  };
  const owner = new OfficeRunner(host);
  await owner.attach();
  owner.dispatch({ t: "agent", staffId: lead.id, at: 2, ev: { kind: "assistant_text", text: "[[確認:報告]]内容です[[/確認]]" } });
  owner.dispatch({ t: "agent", staffId: lead.id, at: 3, ev: { kind: "result", subtype: "success" } });
  let otherRun = run;
  const other = new OfficeRunner({ ...host, getRun: () => otherRun, setRun: (r) => { otherRun = r; } });
  await other.attach();
  const action = { tag: "approval:" + run.approval!.id, action: "ok" };
  const [[first], [second]] = vi.mocked(listenAttentionActions).mock.calls;
  second(action);
  expect(otherRun.approval).not.toBeNull();
  current = false;
  first(action);
  expect(run.approval).not.toBeNull();
  current = true;
  first(action);
  first(action);
  await vi.advanceTimersByTimeAsync(1);
  expect(run.approval).toBeNull();
  expect(agentSend).toHaveBeenCalledTimes(1);
  owner.dispose();
  other.dispose();
});

it.each(["codex", "kiro", "cursor", "goose", "opencode", "codex-acp", "kimi"] as const)("許可を求めずに動く（ことがある）AI（%s）が1人でもいる会話は、裏では動かさない", async (provider) => {
  expect(backgroundOffice(target, [main, office])).toEqual(office);
  const mixed = { ...office, staff: office.staff.map((s, i) => i === office.staff.length - 1 ? { ...s, provider } : s) };
  expect(saveOffices([main, mixed])).toBe(true);
  expect(backgroundOffice(target, [main, mixed])).toBeNull();
  expect(start()).toBe("differentTarget");
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBeNull();
  // 予定は実行済みにせず、会話を開いたときに動かせるまま残す
  expect(loadRoutines()[0].schedule.lastFiredAt).toBeUndefined();
});

it("裏で動いている途中で、許可を求めずに動く AI を加えたら止める", async () => {
  expect(start()).toBe("accepted");
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.id).toBe("job");
  worker.check([main, { ...office, staff: [...office.staff, { ...office.staff.at(-1)!, id: "late", provider: "codex" }] }]);
  expect(worker.id).toBeUndefined();
});
