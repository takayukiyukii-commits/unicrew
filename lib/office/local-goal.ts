import { requestTarget } from "./paused-requests";
import { canSeparate } from "./projects";
import { shareable } from "./shareable";
import { totalTokens, validBudget } from "./token-budget";
import type { Office, OfficeRun } from "./types";

export const goalChecks = 8;
export const goalLength = 4000;
export type LocalGoal = {
  objective: string;
  target: string;
  status: "active" | "paused" | "blocked" | "budget_limited" | "usage_limited" | "complete";
  budget: number;
  inputTokens: number;
  outputTokens: number;
  unsplitTokens: number;
  activeMs: number;
  checks: number;
  lastCheck?: string;
};
export type GoalAction =
  | { action: "set"; objective: string; budget: number }
  | { action: "resume" | "clear"; goal: LocalGoal };

export function goalCommand(body: string) {
  const value=body.trim();
  switch (value.toLowerCase()) {
    case "": case "edit": return "show";
    case "pause": return "pause";
    case "clear": return "clear";
    case "resume": return "resume";
    default: return "set";
  }
}

export function validObjective(value: unknown): value is string {
  return shareable(value,goalLength) && value.trim()===value && !/^\/goal(?:\s|$)/i.test(value);
}

// 開き直しただけで作業を始めない。前回の使用量が読めなければ残量は推測しない。
export function readGoal(value: unknown): LocalGoal | undefined {
  if (!value || typeof value!=="object" || Array.isArray(value)) return;
  const {objective,target,status,budget,inputTokens,outputTokens,unsplitTokens,activeMs,checks,lastCheck}=value as LocalGoal;
  if (!validObjective(objective) || typeof target!=="string" || !/^[a-f0-9]{64}$/.test(target) ||
      !["active","paused","blocked","budget_limited","usage_limited","complete"].includes(status) ||
      !validBudget(budget) || ![inputTokens,outputTokens,unsplitTokens,activeMs,checks].every(n=>Number.isSafeInteger(n) && n>=0) ||
      (lastCheck!==undefined && (typeof lastCheck!=="string" || lastCheck.length>160))) return;
  return { objective,target,budget,inputTokens,outputTokens,unsplitTokens,activeMs,checks,lastCheck,
    status:inputTokens+outputTokens+unsplitTokens>=budget?"budget_limited":status==="active"?"paused":status };
}

export function goalTeam(office: Office) {
  return !office.legacy && !!office.workspace && office.staff.filter(s=>s.lead).length===1 &&
    office.staff.every(s=>s.provider==="codex" || s.provider==="claude") &&
    (office.autoLevel ?? (office.autoMode?"full":"ask"))==="ask";
}

export function fitsGoal(office: Office, run: OfficeRun) {
  return office.id===run.officeId && goalTeam(office) && canSeparate(run) && !run.limitWait && !run.waitingFiles &&
    !run.pausedRequests?.length && !run.checkingRecipient && !run.reports.length &&
    !["running","waiting"].includes(run.routineResults?.[0]?.state??"") && office.staff.every(s=>!!run.staff[s.id]);
}

export function withinGoalLimit(budget: number, setting: number | undefined) {
  return validBudget(budget) && (!validBudget(setting) || budget<=setting);
}

export function startGoal(office: Office, run: OfficeRun, change: GoalAction, setting?: number): LocalGoal | undefined {
  if (change.action==="clear" || !fitsGoal(office,run)) return;
  const target=requestTarget(office);
  if (change.action==="set") {
    if (run.localGoal || !validObjective(change.objective) || !withinGoalLimit(change.budget, setting)) return;
    return { objective:change.objective,target,status:"active",budget:change.budget,
      inputTokens:0,outputTokens:0,unsplitTokens:0,activeMs:0,checks:0 };
  }
  const prior=readGoal(change.goal);
  if (!prior || change.goal!==run.localGoal || change.goal.status==="active" || prior.target!==target ||
      !["paused","blocked","usage_limited"].includes(prior.status) || !withinGoalLimit(prior.budget,setting)) return;
  return {...prior,status:"active"};
}

// 仕事全体の集計には委任・補助の使用量も含まれる。止めた後の別の仕事と混ぜない。
export function goalProgress(run: OfficeRun, status: LocalGoal["status"], at: number): OfficeRun {
  const g=run.localGoal;
  if (!g || !run.usage.forGoal) return run;
  const u=run.usage;
  const activeMs=u.activeMs+(u.activeSince===null?0:Math.max(0,at-u.activeSince));
  const next=totalTokens(u)>=g.budget ? "budget_limited" : g.status==="active"?status:g.status;
  if (g.status===next && g.inputTokens===u.inputTokens && g.outputTokens===u.outputTokens &&
      g.unsplitTokens===(u.unsplitTokens??0) && g.activeMs===activeMs) return run;
  return {...run,localGoal:{...g,status:next,activeMs,inputTokens:u.inputTokens,outputTokens:u.outputTokens,
    unsplitTokens:u.unsplitTokens??0}};
}

// 目標の制御はこの会話内だけ。外の目標や予約の完了処理は呼び出さない。
export function goalPrompt(g: LocalGoal) {
  return [
    "【この会話の目標】",g.objective,
    "目標に沿う作業と検証を進める。新しい許可は与えない。外部の目標やRUNnerの状態を変えない。",
    "達成したら確認した事実と根拠を本文に書き、最終行に単独で [[完了]] と記す。",
    "自分で進められる作業が残る場合だけ、進んだ点と次に行うことを本文に書き、最終行に単独で [[目標続行]] と記す。",
    "指示・承認・情報が必要なら自分で続けず利用者に質問する。取り消された操作を繰り返さない。",
  ].join("\n");
}

export function goalSignal(raw: string) {
  const text=raw.trim();
  if (text.length>200000) return;
  const lines=text.split(/\r?\n/);
  const last=lines.pop();
  if (last!=="[[完了]]" && last!=="[[目標続行]]") return;
  const body=lines.join("\n").trim();
  if (!body || /\[\[(?:完了|目標続行)\]\]/.test(body)) return;
  let fence="";
  for (const line of lines) {
    const edge=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (!edge) continue;
    if (!fence) fence=edge[1];
    else if (edge[1][0]===fence[0] && edge[1].length>=fence.length && !edge[2].trim()) fence="";
  }
  return fence ? undefined : last==="[[完了]]" ? "done" : "next";
}
