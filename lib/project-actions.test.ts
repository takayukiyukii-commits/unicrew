// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { actionIdentity, actionResult, chooseAction, pendingAction, validateReview,
  type ActionStatus, type ProjectReview } from "./project-actions";
import { answerOrContinue, beginWorkflow, currentCode, parseWorkflow, prepareCode, prepareTask,
  readWorkflows, settleCode, taskText, trimWorkflows, type WorkflowRun } from "./workflow";
import { offerSchedule, setSchedule } from "./workflow-schedule";

const target = { id: "id", name: "会話", workspace: "D:/work", root: null, branch: null };
const script = { id: "test", name: "確認", command: "node --version", suggestOnWorktreeCreate: false };
const file: ProjectReview = { revision: "a".repeat(64), shell: "cmd.exe", branch: "main", folder: "D:/work", scripts: [script] };
const choice = chooseAction(target, file, "test");
const action = { kind: "code", script: "test" } as const;
const question = { kind: "question", text: "題は？" } as const;
const task = { kind: "task", text: "まとめる" } as const;
const wait = { kind: "wait", until: "2030-02-01T00:00:00Z" } as const;
const spec = { version: 1 as const, title: "検査", steps: [question, action, task] };
const ready = answerOrContinue(beginWorkflow([], spec, target, "job", 100)[0], "回答", 110);
const started = prepareCode(ready, choice, 120);
const result: ActionStatus = {
  ...actionIdentity(choice), exitCode: 0, phase: "succeeded", output: "外に出さない", truncated: false,
};
const failed = settleCode(started, { ...result, phase: "failed", exitCode: 7 });

function read(run: WorkflowRun) {
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify([run]) });
  return readWorkflows()[0];
}
afterEach(() => vi.unstubAllGlobals());

describe("作業場所の処理", () => {
  it("名前や部分一致では選ばず、承認には本文・手順・回答を含めない", () => {
    expect(Object.keys(choice).sort()).toEqual(["jobId", "location", "revision", "scriptId"]);
    expect(() => chooseAction(target, file, "確認")).toThrow();
    expect(() => chooseAction(target, file, "tes")).toThrow();
    expect(() => chooseAction(target, file, "Test")).toThrow();
    expect(() => chooseAction({ ...target, localBranch: "dev" }, file, script.id)).toThrow();
    expect(() => validateReview({ ...file, revision: "a".repeat(63) })).toThrow();
    expect(() => validateReview({ ...file, scripts: [script, { ...script, id: "TEST" }] })).toThrow();
    for (const value of ["", "a\nb", "\tb", "a\u202eb", "\u200b", "echo\u0000", "a".repeat(4097)]) {
      expect(() => validateReview({ ...file, scripts: [{ ...script, command: value }] })).toThrow();
    }
  });

  it("ファイルは ID だけを指定でき、待ち時間を過ぎてもコマンドは自動実行しない", () => {
    const parse = (steps: unknown[]) => parseWorkflow(JSON.stringify({ ...spec, steps }));
    expect(parse([action]).steps).toEqual([action]);
    for (const bad of [{ ...action, command: "echo" }, { ...action, text: "x" }, { ...action, run: true },
      ...["", "Test 1", "A/B", "A%", "../path", "x\u200b", "a".repeat(65), 4].map((script) => ({ ...action, script }))]) {
      expect(() => parse([bad])).toThrow();
    }
    expect(() => parse([{ ...wait, repeat: { everyHours: 1, count: 2 } }, action])).toThrow();
    const before = beginWorkflow([], parse([wait, action]), target, "w", 0)[0];
    expect(offerSchedule(before)).toBeUndefined();
    expect(() => setSchedule(before, 0, "ai")).toThrow();
    expect(() => prepareCode(before, choice, 500)).toThrow();
    expect(() => answerOrContinue(ready, "", 500)).toThrow();
    expect(() => prepareTask(ready, "ai", ["id"], () => {})).toThrow();
    expect(() => prepareCode(ready, { ...choice, scriptId: "other" }, 500)).toThrow();
  });

  it("別 ID の終了、古い終了、壊れた履歴では進めない", () => {
    expect(read(started)).toEqual(started);
    for (const changed of [{ jobId: crypto.randomUUID() }, { revision: "b".repeat(64) }, { scriptId: "other" }, { exitCode: 23 }]) {
      expect(() => settleCode(started, { ...result, ...changed })).toThrow();
    }
    const first = currentCode(started)!;
    for (const change of [{ position: 2 }, { stopped: true }, { codeAttempts: [first, first] },
      { codeAttempts: [{ ...first, scriptId: "x" }] }, { codeAttempts: [{ ...first, output: "履歴に混ぜない" }] },
      { codeAttempts: [{ ...first, phase: "succeeded" as const, exitCode: 0 }] }]) {
      expect(() => read({ ...started, ...change })).toThrow();
    }
    expect(() => prepareCode(started, choice, 130)).toThrow();
    expect(() => read({ ...failed, position: 2 })).toThrow();
  });

  it("失敗した段だけを再確認できる。終了記録から出力を除き回答は保つ", () => {
    expect(read(failed).position).toBe(1);
    expect(() => prepareCode(failed, choice, 130)).toThrow();
    const retry = chooseAction(target, { ...file, revision: "b".repeat(64) }, "test");
    const running = prepareCode(read(failed), retry, 130);
    expect(() => settleCode(running, result)).toThrow();
    const next = read(settleCode(running, { ...result, ...actionIdentity(retry) }));
    expect(next.codeAttempts?.map((a) => a.phase)).toEqual(["failed", "succeeded"]);
    expect(next.position).toBe(2);
    expect(taskText(next)).toBe("まとめる\n\n題は？\n回答");
    for (const text of [result.output, script.command]) expect(JSON.stringify(next)).not.toContain(text);
    expect(settleCode(next, result)).toBe(next);
    expect(trimWorkflows([{ ...next, answers: {}, stopped: true }], 0)).toHaveLength(1);
  });

  it("停止の競合や再起動後の結果不明を成功や再実行にしない", () => {
    const stopping = settleCode(started, { ...result, phase: "stopping", exitCode: null });
    expect(actionResult(currentCode(stopping)!, { ...result, phase: "running", exitCode: null })).toBe(currentCode(stopping));
    const stopped = read(settleCode(stopping, result));
    expect(stopped.stopped).toBe(true);
    expect(currentCode(stopped)?.phase).toBe("stopped");
    expect(stopped.position).toBe(1);
    const lost = read(settleCode(started, null));
    expect(currentCode(lost)?.phase).toBe("unknown");
    expect(pendingAction(currentCode(lost))).toBe(false);
    for (const run of [stopped, lost]) {
      expect(settleCode(run, result)).toBe(run);
      expect(() => prepareCode(run, chooseAction(target, file, "test"), 160)).toThrow();
    }
  });
});
