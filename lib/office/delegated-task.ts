import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { agentAddress, agentSessionKey } from "./agents";
import { findStaffByAddress } from "./protocol";
import type { Office, OfficeRun, Staff, ThreadLine } from "./types";
import { canQuote } from "./shareable";
import { cleanJobName } from "./job-name";

const direction = {
  implementation: "実装を担当します。必要な変更を絞り、動作を確かめてください。",
  research: "調査を担当します。変更は行わず、根拠と未確認の点を分けてください。",
  review: "レビューを担当します。変更は行わず、問題の箇所・影響と確かめ方を挙げてください。",
  design: "設計を担当します。前提、選択肢と推奨理由を示してください。",
  test: "試験を担当します。実施した条件と結果、試せなかった範囲を示してください。",
  general: "依頼の範囲で作業し、結果と残りを簡潔に報告してください。",
};
export type TaskRole = keyof typeof direction;
export const taskRoles = Object.keys(direction) as TaskRole[];
export type TaskLimits = { role?: TaskRole; approvalRequired?: true };
export const maxWait = 45_000;

export function isTaskRole(role: unknown): role is TaskRole {
  return typeof role === "string" && Object.hasOwn(direction, role);
}

export function taskDirection(role?: TaskRole): string {
  return role && isTaskRole(role)
    ? "今回だけの役割です。本人の指示と許可の範囲を守ってください。" + direction[role] + "\n"
    : "";
}

export function assignment(args: Record<string, unknown>) {
  const { address, task, role, mode, timeoutMs, runtimeMode, jobName } = args;
  if (Object.keys(args).some(key => !["address","task","role","mode","timeoutMs","runtimeMode","jobName"].includes(key)) ||
      (jobName !== undefined && (typeof jobName !== "string" || jobName.length > 64)) ||
      typeof address !== "string" || !address.trim() || address.length > 256 ||
      typeof task !== "string" || !task.trim() || task.length > 4000 || task.includes("\0") ||
      (role !== undefined && !isTaskRole(role)) || (mode !== undefined && mode !== "async" && mode !== "wait") ||
      (runtimeMode !== undefined && runtimeMode !== "inherit" && runtimeMode !== "approval-required") ||
      (timeoutMs !== undefined && (mode !== "wait" || typeof timeoutMs !== "number" ||
          !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxWait))) return;
  return { address, task, role, ask: runtimeMode === "approval-required", job: cleanJobName(jobName),
    wait: mode === "wait" ? timeoutMs ?? 30_000 : 0 };
}

/** 設定を途中で自動に切り替えても、この仕事に付けた上限は残す。 */
export function taskNeedsApproval(run: OfficeRun | null | undefined, staffId: string) {
  if (!run?.awaiting.includes(staffId)) return false;
  const row = lastDelegation(run, staffId);
  return !!row && row.delegation.state === "working" && row.delegation.approvalRequired === true;
}

export type TaskState = "working" | "withheld" | "stopped" | "interrupted" | "failed" | "denied" | "question" | "reported";
const taskIdFormat = /^t-[a-z0-9]{1,12}-[a-z0-9]{1,4}$/;
export interface Delegation extends TaskLimits {
  binding: string;
  state: TaskState;
  changedAt: number;
  /** 再開は同じ仕事の最後の試行だけ。利用者が止めたものを AI 自身は再開できない。 */
  previous?: string;
  stoppedBy?: "lead" | "user";
  continued?: true;
}
type TaskRow = ThreadLine & { delegation: Delegation };

function binding(office: Office, member: Staff, row: Pick<ThreadLine, "id" | "at" | "text">, limits: TaskLimits) {
  const lead = office.staff.find(s => s.lead);
  // 読み直したときに、同じ作業先・宛先・依頼・権限だったことを確かめる。値そのものは渡さない。
  return bytesToHex(sha256(JSON.stringify([
    office.id, office.createdAt, office.folderVisit, office.worktree?.root, office.worktree?.branch,
    office.localBranch?.current, office.autoLevel ?? (office.autoMode ? "full" : "ask"),
    agentSessionKey(office, member), member.id, member.model, member.modelChoice, member.manual,
    lead?.id, lead?.model, lead?.modelChoice, lead?.manual,
    row.id, row.at, row.text,
    // 役割・制限のない既存の依頼は、保存時の照合値を変えない。
    ...(limits.role || limits.approvalRequired ? [limits.role ?? null, !!limits.approvalRequired] : []),
  ])));
}

export function beginDelegation(office: Office, run: OfficeRun, member: Staff, previous?: string, limits: TaskLimits = {}): OfficeRun {
  const lines = run.threads?.[member.id];
  const row = lines?.at(-1);
  if (!lines || !row || row.role !== "in" || row.delegation) return run;
  const delegation: Delegation = { ...limits, binding: binding(office, member, row, limits), state: "working", changedAt: row.at,
    ...(previous ? { previous, continued: true } : {}) };
  return { ...run, threads: { ...run.threads, [member.id]: [...lines.slice(0, -1), { ...row, delegation }] } };
}

export function lastDelegation(run: OfficeRun, id: string): TaskRow | null {
  const row = run.threads?.[id]?.findLast(l => l.role === "in" || l.role === "direct");
  if (row?.role !== "in" || !row.delegation || !taskIdFormat.test(row.id) || !Number.isSafeInteger(row.at) ||
      !Number.isSafeInteger(row.delegation.changedAt) || !/^[a-f0-9]{64}$/.test(row.delegation.binding) ||
      (row.delegation.role !== undefined && !isTaskRole(row.delegation.role)) ||
      (row.delegation.approvalRequired !== undefined && row.delegation.approvalRequired !== true) ||
      (row.delegation.previous !== undefined &&
        (typeof row.delegation.previous !== "string" || !taskIdFormat.test(row.delegation.previous))) ||
      !["working", "stopped", "interrupted", "failed", "denied", "question", "reported", "withheld"].includes(row.delegation.state)) return null;
  return row as TaskRow;
}

/** 個別の手順を丸ごと別の担当へ渡さない。発言の原文は本人の画面に残す。 */
export function mayRelay(office: Office, text: string) {
  return !text.trim() || canQuote(office, text);
}

/** 人が止めた仕事は、次の指示が来るまで別の呼び方でも同じ担当に送り直さない。 */
export function blockedAssignment(run: OfficeRun, id: string): boolean {
  const row = lastDelegation(run, id);
  return !!row && (row.delegation.state === "stopped" || row.delegation.state === "denied" || row.delegation.state === "withheld" ||
    row.delegation.state === "interrupted" || row.delegation.state === "failed") &&
    !run.log.some(m => m.kind === "boss" && m.at > row.delegation.changedAt);
}

export function endDelegation(run: OfficeRun, id: string, state: TaskState, at: number, stoppedBy?: "lead" | "user"): OfficeRun {
  const row = lastDelegation(run, id);
  if (!row || row.delegation.state !== "working") return run;
  const lines = run.threads![id].map(l => l !== row ? l :
    { ...row, delegation: { ...row.delegation, changedAt: at, state, ...(stoppedBy ? { stoppedBy } : {}) } });
  return { ...run, threads: { ...run.threads, [id]: lines } };
}

export function interruptDelegations(run: OfficeRun, at: number, stoppedBy?: "user") {
  for (const id of run.awaiting) run = endDelegation(run, id, stoppedBy ? "stopped" : "interrupted", at, stoppedBy);
  return run;
}

export function taskFor(office: Office, run: OfficeRun, taskId: string) {
  if (office.id !== run.officeId || !taskId) return null;
  const matches = office.staff.flatMap(member => {
    const row = lastDelegation(run, member.id);
    if (!row || row.id !== taskId || member.lead || !run.staff[member.id] ||
        findStaffByAddress(office, agentAddress(member)) !== member) return [];
    return [{ row, member }];
  });
  return matches.length === 1 ? matches[0] : null;
}

export function canStopTask(run: OfficeRun, member: Staff, row: TaskRow) {
  return row.delegation.state === "working" && run.awaiting.includes(member.id) &&
    !run.reports.some(r => r.staffId === member.id) &&
    (run.staff[member.id]?.status === "working" || run.permissions.some(p => p.staffId === member.id));
}

export function canResumeTask(office: Office, run: OfficeRun, member: Staff, row: TaskRow, by: "user" | "lead") {
  const job = row.delegation;
  if (!["stopped", "failed", "interrupted"].includes(job.state) ||
      !office.workspace || run.importedChat || run.approval || run.usage.budgetStopped ||
      run.limitWait || run.permissions.length || run.pending?.length || run.log.some(m => m.kind === "question" && !m.answered) ||
      run.routineResults?.[0]?.state === "running" || run.routineResults?.[0]?.state === "waiting" ||
      run.staff[member.id]?.status !== "idle" || row.text.length > 4000 || !row.text.trim() ||
      row.privateQuote || job.binding !== binding(office, member, row, row.delegation) || !mayRelay(office, row.text)) return false;
  // 人の依頼を取り違えない。自動の再試行は失敗した同じ依頼の一度だけ。
  if (by === "lead" && (job.state !== "failed" || job.continued ||
      run.log.some(m => m.kind === "boss" && m.at > row.at))) return false;
  if (by === "user" && run.busy && !run.awaiting.includes(member.id)) return false;
  return !run.awaiting.includes(member.id) || run.reports.some(r => r.staffId === member.id && r.failed);
}

export function taskSnapshot(office: Office, run: OfficeRun, member: Staff) {
  const row = lastDelegation(run, member.id);
  if (!row || !taskFor(office, run, row.id) || row.delegation.binding !== binding(office, member, row, row.delegation)) return null;
  const waiting = run.permissions.some(p => p.staffId === member.id);
  return { taskId: row.id, address: agentAddress(member),
    state: row.delegation.state === "working" && waiting ? "waiting_permission" : row.delegation.state,
    role: row.delegation.role, runtimeMode: row.delegation.approvalRequired ? "approval-required" : "inherit",
    startedAt: row.at, changedAt: row.delegation.changedAt, previous: row.delegation.previous,
    canStop: canStopTask(run, member, row), canRetry: canResumeTask(office, run, member, row, "lead") };
}
