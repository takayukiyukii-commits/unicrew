import { actionIdentity, actionResult, pendingAction, validActionRecord, validScriptId,
  type ActionIdentity, type ActionRecord, type ActionStatus } from "./project-actions";
import { findHiddenChars } from "./hidden-chars";
import { isRoutineTarget, type RoutineTarget } from "./routine-target";
import type { RoutineGate } from "./routine-delivery";
import { RUN_STATES, type RoutineResult, type RunState } from "./office/routine-history";
import type { OfficeRun } from "./office/types";

export const WORKFLOWS_KEY = "unicrew.workflows.v1";
export const FILE_LIMIT = 64 * 1024;
export type Repetition = { everyHours: number; count: number };
type Step = { kind: "code"; script: string } | { kind: "question"; text: string } | { kind: "task"; text: string } | { kind: "wait"; until: string; repeat?: Repetition };
export type Workflow = { version: 1; title: string; steps: Step[] };
type Attempt = {
  step: number; id: string; result?: RunState;
  series?: string; round?: number; total?: number; sentAt?: number;
};
type Approval = {
  id?: string; team: string; position: number; until: string; text: string; target: RoutineTarget;
  repeat?: Repetition & { round: number; due: number };
};
export type WorkflowRun = {
  id: string; spec: Workflow; target: RoutineTarget; created: number;
  position: number; answers: Record<number, string>; attempts: Attempt[]; stopped?: boolean;
  approved?: Approval;
  codeAttempts?: (ActionRecord & { step: number })[];
};

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid workflow");
}

function exact(value: object, fields: string) {
  requireValid(Object.keys(value).sort().join(",") === fields);
}

export function validText(value: unknown, limit = 2000): value is string {
  return typeof value === "string" && value.length <= limit && !!value.trim() &&
    !findHiddenChars(value).length && !Array.from(value).some((c) => {
      const num = c.charCodeAt(0);
      return (num < 32 && c !== "\n" && c !== "\t") || (num >= 127 && num <= 159);
    });
}

export function validRepeat(value: Repetition) {
  return !!value && Number.isInteger(value.everyHours) && value.everyHours >= 1 && value.everyHours <= 168
    && Number.isInteger(value.count) && value.count >= 2 && value.count <= 30;
}

// 手順ファイルから送り先、権限、コマンドなどを受け取らない。読めない段を飛ばさない。
function validate(spec: Workflow) {
  exact(spec, "steps,title,version");
  requireValid(spec.version === 1 && validText(spec.title, 80) && !/[\n\t]/.test(spec.title));
  requireValid(Array.isArray(spec.steps) && spec.steps.length > 0 && spec.steps.length <= 16);
  for (const [i, step] of spec.steps.entries()) {
    if (step.kind === "code") {
      exact(step, "kind,script");
      requireValid(validScriptId(step.script));
    } else if (step.kind === "wait") {
      if (step.repeat !== undefined) {
        exact(step, "kind,repeat,until");
        exact(step.repeat, "count,everyHours");
        requireValid(validRepeat(step.repeat) && spec.steps[i + 1]?.kind === "task");
      } else exact(step, "kind,until");
      requireValid(typeof step.until === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(step.until)
        && new Date(step.until).toISOString() === step.until.replace("Z", ".000Z"));
    } else {
      exact(step, "kind,text");
      requireValid((step.kind === "question" || step.kind === "task") && validText(step.text, 4000));
    }
  }
  requireValid(spec.steps.at(-1)?.kind === "task" || spec.steps.at(-1)?.kind === "code");
}

export function parseWorkflow(raw: string): Workflow {
  requireValid(new TextEncoder().encode(raw).length <= FILE_LIMIT);
  const spec = JSON.parse(raw);
  validate(spec);
  return spec;
}

export function readWorkflows(): WorkflowRun[] {
  const runs: WorkflowRun[] = JSON.parse(localStorage.getItem(WORKFLOWS_KEY) ?? "[]");
  requireValid(Array.isArray(runs));
  const jobIds = new Set<string>();
  for (const r of runs) {
    validate(r.spec);
    requireValid(isRoutineTarget(r.target) && typeof r.id === "string" && Number.isSafeInteger(r.created)
      && Number.isInteger(r.position) && r.position >= 0 && r.position <= r.spec.steps.length
      && Array.isArray(r.attempts) && r.answers && typeof r.answers === "object");
    if (r.approved !== undefined) requireValid(r.approved && isRoutineTarget(r.approved.target) && typeof r.approved.team === "string" && !!r.approved.team
      && typeof r.approved.text === "string" && typeof r.approved.until === "string" && Number.isInteger(r.approved.position));
    const approval = r.approved;
    const repeat = approval?.repeat;
    if (approval && repeat !== undefined) {
      requireValid(validRepeat(repeat) && typeof approval.id === "string" && !!approval.id
        && Number.isInteger(repeat.round) && repeat.round >= 1 && repeat.round <= repeat.count
        && Number.isSafeInteger(repeat.due) && repeat.due >= Date.parse(approval.until) && repeat.due < 8640000000000000
        && (r.position === approval.position || r.position === approval.position + 1)
        && (repeat.round === 1 || r.position === approval.position + 1));
      const prior = r.attempts.filter((a) => a.series === approval.id);
      requireValid(prior.length === repeat.round - 1 || prior.length === repeat.round);
      for (const [i, attempt] of prior.entries()) {
        requireValid(attempt.step === approval.position + 1 && attempt.round === i + 1 && attempt.total === repeat.count
          && (i + 1 < repeat.round ? attempt.result === "reported" : attempt.result === undefined));
      }
    }
    for (const [index, value] of Object.entries(r.answers)) {
      requireValid(Number(index) < r.position && r.spec.steps[Number(index)]?.kind === "question" && validText(value));
    }
    for (const a of r.attempts) {
      requireValid(r.spec.steps[a.step]?.kind === "task" && Number.isInteger(a.step) && a.step <= r.position
        && typeof a.id === "string" && !!a.id && (a.result === undefined || RUN_STATES.includes(a.result)));
    }
    if (r.codeAttempts !== undefined) {
      requireValid(Array.isArray(r.codeAttempts));
      const previous = new Map<number, ActionRecord>();
      for (const a of r.codeAttempts) {
        exact(a, "exitCode,jobId,phase,revision,scriptId,startedAt,step");
        const step = r.spec.steps[a.step];
        const prior = previous.get(a.step);
        requireValid(validActionRecord(a) && !jobIds.has(a.jobId) && Number.isInteger(a.step)
          && a.step <= r.position && step?.kind === "code" && step.script === a.scriptId
          && (!prior || prior.phase === "failed")
          && (a.phase !== "succeeded" || a.step < r.position)
          && (a.phase !== "stopped" || r.stopped)
          && (!pendingAction(a) || (r === runs[0] && !finished(r) && a.step === r.position && !r.approved)));
        jobIds.add(a.jobId);
        previous.set(a.step, a);
      }
      requireValid(r.codeAttempts.every((a, i, all) => !i || all[i - 1].step <= a.step));
    }
    if (r.spec.steps[r.position]?.kind === "code") requireValid(!r.approved);
    for (let i = 0; i < r.position; i++) {
      if (r.spec.steps[i].kind === "code") requireValid(r.codeAttempts?.some((a) => a.step === i && a.phase === "succeeded"));
      if (r.spec.steps[i].kind === "question") requireValid(validText(r.answers[i]));
      if (r.spec.steps[i].kind === "task") requireValid(r.attempts.some((a) =>
        a.step === i && (a.result === "reported" || a.result === "replied")));
    }
  }
  return runs;
}

/** 各段に残す中断理由。取り消しても、実行済みの回は履歴に残す。 */
export function interruptedSeries(run: WorkflowRun, step: number) {
  const attempt = run.attempts.findLast((a) => a.step === step && !!a.series);
  if (!attempt?.round || !attempt.total || !attempt.result || attempt.round >= attempt.total ||
    run.approved?.id === attempt.series) return;
  return { sent: attempt.round, total: attempt.total,
    reason: attempt.result === "replied" ? "workflow.replyOnly"
      : attempt.result === "reported" ? "workflow.cancelled" : "workflow.repeatEnded" } as const;
}

export function finished(r: WorkflowRun): boolean {
  return !!r.stopped || r.position === r.spec.steps.length;
}

export function beginWorkflow(runs: WorkflowRun[], spec: Workflow, target: RoutineTarget, id: string, now: number) {
  validate(spec);
  requireValid(isRoutineTarget(target) && runs.every(finished));
  const run: WorkflowRun = { id, spec, target, created: now, position: 0, answers: {}, attempts: [] };
  return [run, ...runs];
}

export function trimWorkflows(runs: WorkflowRun[], emptyLimit: number) {
  let count = 0;
  return runs.filter((r) => !r.stopped || r.attempts.length || r.codeAttempts?.length || Object.keys(r.answers).length || ++count <= emptyLimit);
}

// 各操作は定期の仕事と共通の窓間ロック内で行い、画面で確認した履歴と一致するときだけ保存する。
export function assertCurrent(before: WorkflowRun[]) {
  requireValid(JSON.stringify(readWorkflows()) === JSON.stringify(before));
}

export function saveWorkflows(before: WorkflowRun[], next: WorkflowRun[]) {
  assertCurrent(before);
  localStorage.setItem(WORKFLOWS_KEY, JSON.stringify(next));
}

export function answerOrContinue(r: WorkflowRun, answer: string, now: number) {
  const step = r.spec.steps[r.position];
  requireValid(!finished(r) && !r.approved && step && (step.kind === "question" ? validText(answer)
    : step.kind === "wait" && Date.parse(step.until) <= now));
  return { ...r, position: r.position + 1, answers: step.kind === "question"
    ? { ...r.answers, [r.position]: answer } : r.answers };
}

// 会話全体の停止は待ち列も消す。別件がある場合は、手順の画面からは止めない。
export function canStopWorkflow(run: Pick<OfficeRun, "officeId" | "routineResults" | "pending" | "busy">,
  id: string, job: string) {
  const row = run.routineResults?.[0];
  return run.officeId === id && !run.pending?.length && row?.id === job
    && (row.state === "waiting" || (row.state === "running" && run.busy));
}

export function currentCode(r: WorkflowRun) {
  const last = r.codeAttempts?.at(-1);
  return last?.step === r.position ? last : undefined;
}

export function prepareCode(r: WorkflowRun, choice: ActionIdentity, now: number): WorkflowRun {
  const step = r.spec.steps[r.position];
  const last = currentCode(r);
  requireValid(!finished(r) && !r.approved && step?.kind === "code" && choice.scriptId === step.script
    && (!last || last.phase === "failed") && !r.codeAttempts?.some((a) => a.jobId === choice.jobId));
  const attempt = { ...actionIdentity(choice), step: r.position, phase: "running" as const, startedAt: now, exitCode: null };
  requireValid(validActionRecord(attempt));
  return { ...r, codeAttempts: [...(r.codeAttempts ?? []), attempt] };
}

// 記録するのは終了状態のみ。標準出力やコマンドを手順の本文や次の AI への依頼には含めない。
export function settleCode(r: WorkflowRun, status: ActionStatus | null): WorkflowRun {
  const current = currentCode(r);
  if (finished(r) || !current || !pendingAction(current)) return r;
  const record = actionResult(current, status);
  if (record === current) return r;
  return { ...r, position: r.position + Number(record.phase === "succeeded"),
    ...(record.phase === "stopped" ? { stopped: true } : {}),
    codeAttempts: [...(r.codeAttempts ?? []).slice(0, -1), { ...record, step: r.position }] };
}

export function currentAttempt(r: WorkflowRun) {
  const last = r.attempts.at(-1);
  if (last?.step !== r.position) return undefined;
  const approval = r.approved;
  if (approval?.repeat && (last.series !== approval.id || last.round !== approval.repeat.round)) return undefined;
  return last;
}

// 同じ会話の過去の報告を流用しない。失敗後も前の段の回答と試行の記録を残す。
export function reconcile(r: WorkflowRun, results: RoutineResult[], now = Date.now()): WorkflowRun {
  const last = currentAttempt(r);
  if (finished(r) || !last || last.result) return r;
  const result = results.find((row) => row.id === last.id)?.state;
  if (!result || result === "running" || result === "waiting") return r;
  const attempts = [...r.attempts.slice(0, -1), { ...last, result }];
  const approved = r.approved;
  const repeat = approved?.repeat;
  // 返信だけでは次回を予約しない。確認した時点から間隔を空け、休止中の分を連続で送らない。
  if (approved && repeat && result === "reported" && repeat.round < repeat.count) {
    const due = Math.max(now, repeat.due, last.sentAt ?? 0) + repeat.everyHours * 3600000;
    return { ...r, attempts, approved: { ...approved, repeat: { ...repeat, round: repeat.round + 1, due } } };
  }
  return { ...r, attempts, approved: undefined,
    position: r.position + Number(result === "reported" || result === "replied") };
}

export function taskText(r: WorkflowRun) {
  const step = r.spec.steps[r.position];
  requireValid(step?.kind === "task");
  const lines = [step.text];
  for (let i = r.position - 1; i >= 0; i--) {
    const prior = r.spec.steps[i];
    if (prior.kind === "task") break;
    if (prior.kind === "question") {
      requireValid(validText(r.answers[i]));
      lines.splice(1, 0, prior.text + "\n" + r.answers[i]);
    }
  }
  return lines.join("\n\n");
}

export function prepareTask(r: WorkflowRun, id: string, opened: readonly string[] | undefined,
  save: (next: WorkflowRun) => void, scheduledAt?: number) {
  const previous = currentAttempt(r);
  const repeat = r.approved?.repeat;
  requireValid(!r.approved || (repeat && scheduledAt !== undefined && repeat.due <= scheduledAt));
  requireValid(!finished(r) && (!previous || previous.result === "failed" || previous.result === "stopped"));
  const text = taskText(r);
  const attempt: Attempt = { step: r.position, id };
  if (repeat) Object.assign(attempt, { series: r.approved?.id, round: repeat.round, total: repeat.count, sentAt: scheduledAt });
  const next: WorkflowRun = { ...r, attempts: [...r.attempts, attempt] };
  let used = false;
  const gate: RoutineGate = (office) => {
    if (office !== r.target.id || opened?.filter((k) => k === office).length !== 1) return "severalWindows";
    if (used) return "recordFailed";
    used = true;
    save(next);
    return "ready";
  };
  const suffix = repeat ? " · " + repeat.round + "/" + repeat.count : "";
  gate.routine = { id, label: r.spec.title + " (" + (r.position + 1) + "/" + r.spec.steps.length + ")" + suffix,
    manual: scheduledAt === undefined };
  return { gate, text };
}
