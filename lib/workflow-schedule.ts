import { agentAddress, taskKind } from "./office/agents";
import { shortHash } from "./storage";
import { autoLevelOf } from "./office/engine";
import type { Office } from "./office/types";
import { sameTarget, type RoutineTarget } from "./routine-target";
import type { RoutineGate } from "./routine-delivery";
import { answerOrContinue, currentAttempt, finished, prepareTask, readWorkflows, saveWorkflows, taskText,
  validRepeat, type Repetition, type WorkflowRun } from "./workflow";

export const WORKFLOW_CHANGED = "unicrew:workflow-changed";

export function workflowTeam(office: Office, auth: string) {
  if (auth !== "subscription" || !office.staff.some((s) => s.lead) || office.staff.some((s) => !agentAddress(s))) return "";
  // 仕事のやり方の本文を予約に複製せず、編集を見分けるための印だけを残す。
  const instructions = JSON.stringify([office.name, office.tagline, office.departments.map((d) => [d.id, d.name]),
    office.staff.map((s) => [s.deptId, s.manual, taskKind(s)])]);
  return JSON.stringify(["agents-v1", auth, autoLevelOf(office), office.staff.map((s) => [
    s.id, agentAddress(s), s.lead, s.provider, s.model,
    ...(s.cliProfile === undefined ? [] : [{ profile:s.cliProfile }]),
    // 既存予約の比較は同じまま。モデル・強さ・文脈・Thinking を変更したときだけ確認し直す。
    ...(s.modelChoice === undefined ? [] : [s.modelChoice?.model, s.modelChoice?.effort ?? null]),
    ...(s.modelChoice?.contextWindow === undefined && s.modelChoice?.thinking === undefined && s.modelChoice?.ultrathink === undefined
      ? [] : [s.modelChoice?.contextWindow ?? null, s.modelChoice?.thinking ?? null, s.modelChoice?.ultrathink ?? null]),
  ]),
    instructions.length, shortHash(instructions)]);
}

export function offerSchedule(run: WorkflowRun) {
  const position = run.approved?.repeat ? run.approved.position : run.position;
  const wait = run.spec.steps[position];
  if (finished(run) || wait?.kind !== "wait" || run.spec.steps[position + 1]?.kind !== "task") return;
  const next = { ...run, position: position + 1 };
  return { position, until: wait.until, text: taskText(next), target: run.target };
}

export function setSchedule(run: WorkflowRun, now: number, team: string, series?: Repetition): WorkflowRun {
  const approved = offerSchedule(run);
  if (!team || !approved || run.approved || Date.parse(approved.until) <= now) throw new Error("Schedule changed");
  if (series && !validRepeat(series)) throw new Error("Invalid repetition");
  const repeat = series && { ...series, round: 1, due: Date.parse(approved.until) };
  return { ...run, approved: { ...approved, id: crypto.randomUUID(), team, repeat } };
}

// 返信記録が先に届いていても、本人が選んだ同じ予約だけを取り消す。
export function cancelSchedule(expected: WorkflowRun, current: WorkflowRun): WorkflowRun {
  const approved = current?.approved;
  if (!approved || !expected.approved || expected.id !== current.id || approved.id !== expected.approved.id ||
    (!approved.id && JSON.stringify(expected.approved) !== JSON.stringify(approved))) throw new Error("Schedule changed");
  const between = approved.repeat && current.position === approved.position + 1 && !currentAttempt(current);
  return { ...current, approved: undefined, position: current.position + Number(!!between) };
}

// 定期の仕事と共通の窓間ロックの中で呼ぶ。指定した会話が空くまでは予約を消さない。
// ファイルだけでは予約しない。各回の送信前にも、承認した本文と送り先を照合する。
export function deliverScheduledTask(enabled: boolean, opened: readonly string[] | undefined, now: number,
  deliver: (text: string, target: RoutineTarget, gate: RoutineGate) => boolean) {
  if (!enabled || !opened?.length) return false;
  const runs = readWorkflows();
  const run = runs[0];
  const approved = run?.approved;
  // 以前の予約は担当の指示を照合できない。取り消して再確認してもらう。
  if (!approved?.id || finished(run) || currentAttempt(run) || !opened.includes(run.target.id)) return false;
  const offer = offerSchedule(run);
  if (!offer || (approved.repeat?.due ?? Date.parse(offer.until)) > now || offer.until !== approved.until ||
      offer.position !== approved.position || offer.text !== approved.text ||
      !sameTarget(offer.target, approved.target) || opened.filter((id) => id === run.target.id).length !== 1) return false;
  const next = approved.position === run.position
    ? answerOrContinue({ ...run, approved: undefined }, "", now) : run;
  const delivery = approved.repeat ? { ...next, approved } : next;
  const { text, gate } = prepareTask(delivery, "workflow." + crypto.randomUUID(), opened, (sent) => {
    saveWorkflows(runs, [sent, ...runs.slice(1)]);
    window.dispatchEvent(new Event(WORKFLOW_CHANGED));
  }, now);
  gate.approvedTeam = approved.team;
  return deliver(text, run.target, gate);
}
