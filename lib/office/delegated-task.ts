import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { agentAddress, agentSessionKey } from "./agents";
import { findStaffByAddress } from "./protocol";
import type { Office, OfficeJob, OfficeRun, Staff, ThreadLine } from "./types";
import { canQuote } from "./shareable";
import { cleanJobName } from "./job-name";
import { isActive, MAX_OPEN_JOBS, openJobCount, stopPending } from "./jobs";
import { numbered } from "./asks";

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
  /** 頼んだときの仕事の番号（返事待ちの間に別の仕事を受けるとき）。続きから頼むときの戻り先はこれだけで決める。 */
  job?: string;
  /** 頼んだときの仕事を取り消した（仕事の記録が一覧から消えたあとも、続きから頼まない）。 */
  cancelled?: true;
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
    ...(previous ? { previous, continued: true } : {}), ...(jobFor(run, lines, previous) ? { job: jobFor(run, lines, previous) } : {}) };
  return { ...run, threads: { ...run.threads, [member.id]: [...lines.slice(0, -1), { ...row, delegation }] } };
}

/** 新しい依頼の記録に付ける仕事の番号。続きから頼んだ依頼は、前の依頼の仕事が動いていればそれを引き継ぐ。 */
function jobFor(run: OfficeRun, lines: ThreadLine[], previous?: string): string | undefined {
  const before = previous ? lines.find((l) => l.id === previous)?.delegation?.job : undefined;
  return before !== undefined && (before === run.jobId || run.jobs?.some((j) => j.id === before && isActive(j))) ? before : run.jobId;
}

export function lastDelegation(run: OfficeRun, id: string): TaskRow | null {
  const row = run.threads?.[id]?.findLast(l => l.role === "in" || l.role === "direct");
  if (row?.role !== "in" || !row.delegation || !taskIdFormat.test(row.id) || !Number.isSafeInteger(row.at) ||
      !Number.isSafeInteger(row.delegation.changedAt) || !/^[a-f0-9]{64}$/.test(row.delegation.binding) ||
      (row.delegation.role !== undefined && !isTaskRole(row.delegation.role)) ||
      (row.delegation.approvalRequired !== undefined && row.delegation.approvalRequired !== true) ||
      (row.delegation.previous !== undefined &&
        (typeof row.delegation.previous !== "string" || !taskIdFormat.test(row.delegation.previous))) ||
      (row.delegation.job !== undefined && (typeof row.delegation.job !== "string" || !row.delegation.job || row.delegation.job.length > 80)) ||
      (row.delegation.cancelled !== undefined && row.delegation.cancelled !== true) ||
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

/** 取り消した仕事の依頼に印を付ける（停止を確かめて仕事の記録が消えたあとも、その依頼を続きから頼めないようにする）。 */
export function markCancelledJob(run: OfficeRun, job: string): OfficeRun {
  if (!run.threads) return run;
  let threads = run.threads;
  for (const id of Object.keys(run.threads)) {
    const row = lastDelegation(run, id);
    if (!row || row.delegation.job !== job || row.delegation.cancelled) continue;
    threads = { ...threads, [id]: run.threads[id].map(l => l !== row ? l : { ...row, delegation: { ...row.delegation, cancelled: true as const } }) };
  }
  return threads === run.threads ? run : { ...run, threads };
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
  // 受け取り不明で戻した前の報告は数えない（同じ担当の新しい依頼が作業中なら止められる）
  return row.delegation.state === "working" && run.awaiting.includes(member.id) &&
    !run.reports.some(r => r.staffId === member.id && !r.uncertain) &&
    (run.staff[member.id]?.status === "working" || run.permissions.some(p => p.staffId === member.id));
}

export function canResumeTask(office: Office, run: OfficeRun, member: Staff, row: TaskRow, by: "user" | "lead") {
  const job = row.delegation;
  if (!["stopped", "failed", "interrupted"].includes(job.state) || run.stopping?.includes(member.id) ||
      // 確認・質問の答えを待つ間に止めるのは、仕事に番号の無い会話（仕事が1つだけ）だけ。番号の付いた会話では、待つのはその仕事だけ
      !office.workspace || run.importedChat || (!numbered(run) && (!!run.approval || run.log.some(m => m.kind === "question" && !m.answered))) ||
      run.usage.budgetStopped || run.limitWait || run.permissions.length || run.pending?.length ||
      run.routineResults?.[0]?.state === "running" || run.routineResults?.[0]?.state === "waiting" ||
      run.staff[member.id]?.status !== "idle" || row.text.length > 4000 || !row.text.trim() ||
      row.privateQuote || job.binding !== binding(office, member, row, row.delegation) || !mayRelay(office, row.text)) return false;
  // 人の依頼を取り違えない。自動の再試行は失敗した同じ依頼の一度だけ。
  if (by === "lead" && (job.state !== "failed" || job.continued ||
      run.log.some(m => m.kind === "boss" && m.at > row.at))) return false;
  if (by === "user" && run.busy && !run.awaiting.includes(member.id)) return false;
  if (job.cancelled || (by === "user" && !resumeHome(run, row))) return false;
  return !run.awaiting.includes(member.id) || run.reports.some(r => r.staffId === member.id && r.failed && !r.uncertain);
}

/**
 * 利用者が「続きから頼む」とき、その依頼を戻す仕事（返事待ちの間に別の仕事を受ける会話だけ）。
 * - 頼んだときの仕事がいまの仕事なら、いまの仕事のまま（"current"）
 * - 止めて置いた・止めた仕事なら、その仕事（取り消した・止まったか確かめ中の仕事、上限を超える再開は断る）
 * - 戻り先が分からない（古い記録・仕事がもう無い）なら、ほかに動いている仕事が無いときだけいまの仕事で続ける
 *   （担当の名前だけで仕事を当てない。ほかの仕事の報告・完了に混ぜない）
 */
export function resumeHome(run: OfficeRun, row: TaskRow): "current" | OfficeJob | null {
  // 取り消した仕事の依頼は、仕事の記録が消えたあとも戻さない（いまの仕事に入れない）
  if (row.delegation.cancelled) return null;
  const id = row.delegation.job;
  if (id !== undefined && id === run.jobId) return "current";
  const home = id === undefined ? undefined : run.jobs?.find((j) => j.id === id);
  if (!home) return run.jobs?.some(isActive) ? null : "current";
  if (home.state === "cancelled" || stopPending(run, home)) return null;
  if (!isActive(home) && openJobCount(run) >= MAX_OPEN_JOBS) return null;
  return home;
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
