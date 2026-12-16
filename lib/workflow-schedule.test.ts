import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RoutineGate } from "./routine-delivery";
import { answerOrContinue, beginWorkflow, currentAttempt, interruptedSeries, parseWorkflow, readWorkflows, reconcile, saveWorkflows, type Workflow } from "./workflow";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { cancelSchedule, deliverScheduledTask, offerSchedule, setSchedule, workflowTeam } from "./workflow-schedule";

const until = "2031-01-01T09:00:00Z";
const then = Date.parse(until);
const target = { id: "one", name: "会話", root: null, workspace: "D:/one", branch: null };
const spec: Workflow = { title: "日時の指定", version: 1, steps: [
  { kind: "question", text: "場所は？" }, { kind: "wait", until },
  { kind: "task", text: "調べて" }, { kind: "task", text: "次の仕事" },
] };
const initial = answerOrContinue(beginWorkflow([], spec, target, "id", 1)[0], "駅前", 5);
const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "検査", workspace: "D:/one", now: 1 });
const team = workflowTeam(office, "subscription");
const scheduled = setSchedule(initial, then - 1, team);
const send = vi.fn((_text: string, to: typeof target | { id: string }, gate: RoutineGate) => gate(to.id) === "ready");
beforeEach(() => {
  localStorage.clear();
  send.mockClear();
});
afterEach(() => localStorage.clear());

it("ファイルの日時だけで送らず、確認した1件だけを再起動後の時刻に送る", () => {
  saveWorkflows([], [initial]);
  expect(deliverScheduledTask(true, ["one"], then, send)).toBe(false);
  expect(offerSchedule(initial)?.text).toBe("調べて\n\n場所は？\n駅前");
  saveWorkflows([initial], [scheduled]);
  expect(() => setSchedule(initial, then, team)).toThrow();
  expect(() => answerOrContinue(scheduled, "", then)).toThrow();
  expect(deliverScheduledTask(true, ["one"], then - 1, send)).toBe(false);
  expect(deliverScheduledTask(false, ["one"], then, send)).toBe(false);
  expect(deliverScheduledTask(true, ["two"], then, send)).toBe(false);
  expect(deliverScheduledTask(true, ["one", "one"], then, send)).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(deliverScheduledTask(true, ["one"], then, () => false)).toBe(false);
  expect(readWorkflows()[0]).toEqual(scheduled);
  expect(deliverScheduledTask(true, ["one"], then + 1, send)).toBe(true);
  expect(deliverScheduledTask(true, ["one"], then + 2, send)).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
  const current = readWorkflows()[0];
  expect(current.approved).toBeUndefined();
  expect(current.position).toBe(2);
  expect(current.attempts).toHaveLength(1);
  expect(send.mock.calls[0][2].approvedTeam).toBe(team);
  expect(send.mock.calls[0][2].routine).toMatchObject({ manual: false, id: current.attempts[0].id });
});

it("担当・モデル・許可・認証方式が変われば以前の承認を使わない", () => {
  expect(team).toBeTruthy();
  expect(workflowTeam({ ...office, autoLevel: "full" }, "subscription")).not.toBe(team);
  expect(workflowTeam({ ...office, staff: office.staff.map((s) => ({ ...s, id: "changed" })) }, "subscription")).not.toBe(team);
  expect(workflowTeam({ ...office, staff: office.staff.map((s) => ({ ...s, model: s.model === "opus" ? "sonnet" : "opus" })) }, "subscription")).not.toBe(team);
  // 担当を名前で指定した依頼の送り先も固定する。
  expect(workflowTeam({ ...office, staff: office.staff.map((s) => ({ ...s, name: "旧名" })) }, "subscription")).toBe(team);
  const manual = "更新した指示を予約には書き込まない";
  const edited = workflowTeam({ ...office, staff: office.staff.map((s) => ({ ...s, manual })) }, "subscription");
  expect(edited).not.toBe(team);
  expect(edited).not.toContain(manual);
  expect(workflowTeam({ ...office, staff: office.staff.map((s) => ({ ...s, taskKind: "動作確認" as const })) }, "subscription")).not.toBe(team);
  expect(workflowTeam(office, "apikey")).toBe("");
  expect(() => setSchedule(initial, then - 1, "")).toThrow();
});

it("予約取り消し、停止、回答・場所・日時の変更後は送らない", () => {
  for (const run of [
    { ...scheduled, stopped: true }, { ...scheduled, approved: undefined },
    { ...scheduled, target: { ...target, workspace: "D:/other" } },
    { ...scheduled, answers: { 0: "別の回答" } },
    { ...scheduled, approved: { ...scheduled.approved!, until: "2020-01-01T00:00:00Z" } },
  ]) {
    saveWorkflows(readWorkflows(), [run]);
    expect(deliverScheduledTask(true, ["one"], then, send)).toBe(false);
  }
  expect(send).not.toHaveBeenCalled();
});

it("受け渡す直前に別窓で取り消されたら記録を上書きしない", () => {
  saveWorkflows([], [scheduled]);
  expect(() => deliverScheduledTask(true, ["one"], then, (_, to, gate) => {
    saveWorkflows([scheduled], [initial]);
    return gate(to.id) === "ready";
  })).toThrow();
  expect(readWorkflows()).toEqual([initial]);
});

const every = { everyHours: 6, count: 3 };
const series = setSchedule(initial, then - 1, team, every);
const hour = 3600000;
function record(result: "reported" | "replied" | "failed" | "stopped" | "unknown", time: number) {
  const [run] = readWorkflows();
  const next = reconcile(run, [{ id: currentAttempt(run)!.id, state: result, manual: false, label: "報告",
    startedAt: time - 1, updatedAt: time }], time);
  saveWorkflows([run], [next]);
  return next;
}
const tick = (at: number) => deliverScheduledTask(true, ["one"], at, send);

it("繰り返しの提案だけでは予約しない。端数、回数と間隔の範囲外、次が質問の指定は拒む", () => {
  const file = (repeat: object, next: object = spec.steps[2]) => JSON.stringify({
    ...spec, steps: [{ kind: "wait", until, repeat }, next, spec.steps[3]],
  });
  const draft = beginWorkflow([], parseWorkflow(file(every)), target, "draft", 3)[0];
  expect(draft.approved).toBeUndefined();
  expect(setSchedule(draft, then - 1, team).approved?.repeat).toBeUndefined();
  for (const invalid of [{ ...every, count: 1 }, { ...every, count: 31 }, { ...every, count: 2.5 },
    { ...every, everyHours: 0 }, { ...every, everyHours: 169 }]) {
    expect(() => parseWorkflow(file(invalid))).toThrow();
    expect(() => setSchedule(initial, then - 1, team, invalid)).toThrow();
  }
  expect(() => parseWorkflow(file(every, spec.steps[0]))).toThrow();
  expect(() => parseWorkflow(file({ ...every, approved: true }))).toThrow();
});

it("休止後に1回だけ送り、完了を確認してから間隔を空け、合計回数で終了する", () => {
  saveWorkflows([], [series]);
  const late = then + 10 * hour;
  expect(tick(late)).toBe(true);
  expect(tick(late + hour)).toBe(false);
  const ready = record("reported", late + hour);
  expect(ready.approved?.repeat?.due).toBe(late + 7 * hour);
  expect(currentAttempt(ready)).toBeUndefined();
  expect(tick(late + 7 * hour - 1)).toBe(false);
  expect(tick(late + 7 * hour)).toBe(true);
  expect(tick(late + 9 * hour)).toBe(false);
  const [waiting] = readWorkflows();
  expect(reconcile(waiting, [{ id: ready.attempts[0].id, state: "reported", manual: false,
    label: "前の回", startedAt: late, updatedAt: late + hour }])).toBe(waiting);
  record("reported", late + 10 * hour);
  expect(tick(late + 16 * hour)).toBe(true);
  const after = record("reported", late + 17 * hour);
  expect(after.approved).toBeUndefined();
  expect(after.position).toBe(3);
  expect(after.attempts.map((a) => a.round)).toEqual([1, 2, 3]);
  expect(new Set(after.attempts.map((a) => a.id)).size).toBe(3);
  expect(tick(late + 36 * hour)).toBe(false);
  expect(send.mock.calls.map((args) => args[0])).toEqual(Array(3).fill("調べて\n\n場所は？\n駅前"));
});

it("失敗・停止・結果不明・返信だけのときは自動で繰り返さない", () => {
  for (const state of ["failed", "stopped", "unknown", "replied"] as const) {
    saveWorkflows(readWorkflows(), [series]);
    expect(tick(then)).toBe(true);
    const after = record(state, then);
    expect(after.approved).toBeUndefined();
    expect(interruptedSeries(after, 2)).toEqual({ sent: 1, total: 3,
      reason: state === "replied" ? "workflow.replyOnly" : "workflow.repeatEnded" });
    expect(interruptedSeries(after, 3)).toBeUndefined();
    expect(tick(then + 72 * hour)).toBe(false);
  }
});

it("送信中の取消はその回の結果を受け付ける。返信直後の取消は次回を消し、予約し直したものに触らない", () => {
  saveWorkflows([], [series]);
  tick(then);
  const [active] = readWorkflows();
  saveWorkflows([active], [cancelSchedule(series, active)]);
  expect(record("reported", then).position).toBe(3);
  expect(tick(then + 10 * hour)).toBe(false);
  saveWorkflows(readWorkflows(), [series]);
  tick(then);
  const between = record("reported", then);
  const cancelled = cancelSchedule(series, between);
  expect(cancelled.position).toBe(3);
  expect(interruptedSeries(cancelled, 2)).toEqual({ sent: 1, total: 3, reason: "workflow.cancelled" });
  expect(cancelled.approved).toBeUndefined();
  expect(() => cancelSchedule(series, setSchedule(initial, then - 1, team, every))).toThrow();
});

it("以前の予約は期限後も保留し、取り消せば本人が手動で送れる", () => {
  const legacy = { ...scheduled, approved: { ...scheduled.approved!, id: undefined, team: "legacy" } };
  saveWorkflows([], [legacy]);
  expect(tick(then + hour)).toBe(false);
  expect(send).not.toHaveBeenCalled();
  const cancelled = cancelSchedule(legacy, readWorkflows()[0]);
  expect(answerOrContinue(cancelled, "", then + hour).position).toBe(2);
});
