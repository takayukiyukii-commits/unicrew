// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerOrContinue, beginWorkflow, canStopWorkflow, currentAttempt, FILE_LIMIT, parseWorkflow, prepareTask, readWorkflows,
  reconcile, saveWorkflows, taskText, trimWorkflows, type Workflow, type WorkflowRun } from "./workflow";
import type { RoutineResult, RunState } from "./office/routine-history";

const target = { id: "a", name: "A", workspace: "C:/a", root: null, branch: null };
const task = { kind: "task", text: "案を出す" } as const;
const spec: Workflow = { version: 1, title: "整理", steps: [
  { kind: "question", text: "何案？" }, task, { kind: "wait", until: "2030-02-01T00:00:00Z" }, task,
] };
const first = beginWorkflow([], spec, target, "one", 123)[0];
const ready = answerOrContinue(first, "3案", 123);
function receipt(state: RunState, id = "job"): RoutineResult {
  return { state, id, manual: true, startedAt: 1, updatedAt: 2, label: "整理" };
}
function send(r: WorkflowRun, id = "job") {
  let sent = r;
  expect(prepareTask(r, id, ["a"], (value) => { sent = value; }).gate("a")).toBe("ready");
  return sent;
}
afterEach(() => vi.unstubAllGlobals());

describe("手順をつなぐ仕事", () => {
  it("ファイルを読んでも指示を送らず、読めない段や別の送り先を拒む", () => {
    expect(parseWorkflow(JSON.stringify(spec))).toEqual(spec);
    for (const invalid of [{ ...spec, target }, { ...spec, version: 2 }, { ...spec, title: "a\u202eb" },
      ...[[], Array(17).fill(task), [{ ...task, execute: true }], [{ ...task, text: "a\u0000b" }],
        [{ kind: "shell", text: "x" }, task], [{ kind: "wait", until: "2030-02-30T00:00:00Z" }, task],
        [{ kind: "wait", until: "2030-02-01T10:00:00" }, task], [spec.steps[0]]].map((steps) => ({ ...spec, steps }))]) {
      expect(() => parseWorkflow(JSON.stringify(invalid))).toThrow();
    }
    expect(() => parseWorkflow(" ".repeat(FILE_LIMIT) + JSON.stringify(spec))).toThrow();
    expect(() => beginWorkflow([first], spec, target, "two", 999)).toThrow();
  });

  it("回答を次の一通にだけ含め、指定日時より前には進めない", () => {
    expect(() => answerOrContinue(first, "隠し\u200b文字", 1)).toThrow();
    expect(() => answerOrContinue(ready, "飛ばす", 1)).toThrow();
    expect(taskText(ready)).toBe("案を出す\n\n何案？\n3案");
    const wait = reconcile(send(ready), [receipt("reported")]);
    const date = Date.parse("2030-02-01T00:00:00Z");
    expect(() => answerOrContinue(wait, "", date - 1)).toThrow();
    expect(taskText(answerOrContinue(wait, "", date))).toBe("案を出す");
  });

  it("別の会話・複数窓・記録失敗では渡さず、二重に実行しない", () => {
    const save = vi.fn();
    for (const windows of [undefined, [], ["a", "a"]]) {
      expect(prepareTask(ready, "job", windows, save).gate("a")).toBe("severalWindows");
    }
    const { gate } = prepareTask(ready, "job", ["a"], save);
    expect(gate("b")).toBe("severalWindows");
    expect(save).not.toHaveBeenCalled();
    expect(gate("a")).toBe("ready");
    expect(gate("a")).toBe("recordFailed");
    expect(save).toHaveBeenCalledTimes(1);
    expect(() => prepareTask(ready, "job", ["a"], () => { throw new Error("容量不足"); }).gate("a")).toThrow("容量不足");
  });

  it("再起動・結果不明・過去の同名の返信を再送や成功の理由にしない", () => {
    const sent = send(ready);
    expect(reconcile(sent, [receipt("replied", "another")])).toBe(sent);
    for (const state of ["running", "waiting", "unknown", "empty"] as const) {
      const restored = reconcile(JSON.parse(JSON.stringify(sent)), [receipt(state)]);
      expect(restored.position).toBe(1);
      expect(() => send(restored)).toThrow();
    }
    expect(() => send({ ...ready, stopped: true })).toThrow();
  });

  it("失敗した段だけを再度依頼し、古い返信が届いても進めない", () => {
    const failed = reconcile(send(ready), [receipt("failed")]);
    const retried = send(failed, "again");
    expect(currentAttempt(retried)?.id).toBe("again");
    expect(reconcile(retried, [receipt("replied")])).toBe(retried);
    const after = reconcile(retried, [receipt("replied", "again")]);
    expect(after.position).toBe(2);
    expect(after.answers).toEqual({ 0: "3案" });
    expect(after.attempts.map((a) => a.result)).toEqual(["failed", "replied"]);
  });

  it("許可待ちも止められるが、ほかの会話・別の試行・送信待ちがあるときは止めない", () => {
    const waiting = { officeId: "a", routineResults: [receipt("waiting")], busy: false };
    expect(canStopWorkflow(waiting, "a", "job")).toBe(true);
    expect(canStopWorkflow(waiting, "b", "job")).toBe(false);
    expect(canStopWorkflow(waiting, "a", "before")).toBe(false);
    const running = { ...waiting, routineResults: [receipt("running")], busy: true };
    expect(canStopWorkflow(running, "a", "job")).toBe(true);
    expect(canStopWorkflow({ ...running, pending: ["別件"] }, "a", "job")).toBe(false);
  });

  it("未着手で停止した古い記録だけを間引く", () => {
    const empty = { ...first, stopped: true };
    const keep = [{ ...send(ready), stopped: true }, { ...ready, stopped: true }];
    expect(trimWorkflows([empty, ...keep, { ...empty, id: "old" }], 1)).toEqual([empty, ...keep]);
    expect(trimWorkflows([first, empty, ...keep], 0)).toEqual([first, ...keep]);
  });

  it("別窓の変更や破損した履歴を上書きしない", () => {
    let data: string | null = null;
    vi.stubGlobal("localStorage", { getItem: () => data, setItem: (_: string, value: string) => { data = value; } });
    saveWorkflows([], [first]);
    expect(readWorkflows()).toEqual([first]);
    saveWorkflows([first], [ready]);
    expect(() => saveWorkflows([first], [])).toThrow();
    expect(readWorkflows()).toEqual([ready]);
    data = "invalid";
    expect(() => saveWorkflows([], [])).toThrow();
    expect(data).toBe("invalid");
  });
});
