import { findHiddenChars } from "./hidden-chars";
import type { RoutineTarget } from "./routine-target";

// 作業場所のコマンドは確認用。起動や予約に本文を渡す口は作らない。
export type ProjectScript = {
  id: string; name: string; command: string; icon?: "play" | "check" | "build" | "test" | "install";
  suggestOnWorktreeCreate: boolean;
};
export type ProjectReview = {
  revision: string; folder: string; shell: "cmd.exe" | "/bin/sh"; branch: string | null; scripts: ProjectScript[];
};
export type ActionIdentity = { jobId: string; scriptId: string; revision: string };
export type ActionPhase = "running" | "stopping" | "succeeded" | "failed" | "stopped" | "unknown";
export type ActionRecord = ActionIdentity & { startedAt: number; phase: ActionPhase; exitCode: number | null };
export type ActionStatus = ActionIdentity & { phase: ActionPhase; exitCode: number | null; output: string; truncated: boolean };
type Location = Pick<RoutineTarget, "workspace" | "root" | "branch" | "localBranch">;
export type ActionChoice = ActionIdentity & { location: Location };

const PHASES = ["running", "stopping", "succeeded", "failed", "stopped", "unknown"] as const;
export const pendingAction = (a?: Pick<ActionRecord, "phase">) => a?.phase === "running" || a?.phase === "stopping";
export const validScriptId = (s: unknown): s is string => typeof s === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(s);
const revision = (s: unknown) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
export function actionIdentity({ jobId, scriptId, revision }: ActionIdentity): ActionIdentity {
  return { jobId, scriptId, revision };
}
export function sameAction(a: ActionIdentity, b: ActionIdentity) {
  return a.jobId === b.jobId && a.scriptId === b.scriptId && a.revision === b.revision;
}

function validState(a: Omit<ActionRecord, "startedAt">) {
  return !!a && typeof a.jobId === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(a.jobId)
    && validScriptId(a.scriptId) && revision(a.revision) && PHASES.includes(a.phase)
    && (a.exitCode === null || Number.isSafeInteger(a.exitCode))
    && (a.phase !== "succeeded" || a.exitCode === 0)
    && (a.phase !== "failed" || a.exitCode !== 0)
    && (!pendingAction(a) || a.exitCode === null);
}

export function validActionRecord(a: ActionRecord) {
  return validState(a) && Number.isSafeInteger(a.startedAt) && a.startedAt >= 0;
}

function line(s: string, max: number) {
  return typeof s === "string" && !!s && s.trim() === s && s.length <= max && !findHiddenChars(s).length &&
    !Array.from(s).some((c) => c.charCodeAt(0) < 32 || /[\u007f-\u009f\u2028\u2029]/u.test(c));
}

export function validateReview(review: ProjectReview) {
  if (!review || !revision(review.revision) || !line(review.folder, 4096)
    || !["cmd.exe", "/bin/sh"].includes(review.shell) || (review.branch !== null && !line(review.branch, 512))
    || !Array.isArray(review.scripts) || !review.scripts.length || review.scripts.length > 50) throw new Error("ACTION_INVALID");
  const ids = new Set<string>();
  for (const item of review.scripts) {
    if (!item || !validScriptId(item.id) || ids.has(item.id.toLowerCase()) || !line(item.name, 80) ||
      !line(item.command, 4096) || typeof item.suggestOnWorktreeCreate !== "boolean"
      || (item.icon !== undefined && !["play", "check", "build", "test", "install"].includes(item.icon))) {
      throw new Error("ACTION_INVALID");
    }
    ids.add(item.id.toLowerCase());
  }
  return review;
}

function locationOf({ workspace, root, branch, localBranch }: RoutineTarget): Location {
  return { workspace, root, branch, localBranch };
}

export function chooseAction(target: RoutineTarget, review: ProjectReview, scriptId: string): ActionChoice {
  if (!validateReview(review).scripts.some((s) => s.id === scriptId)
    || ((target.localBranch ?? target.branch) && (target.localBranch ?? target.branch) !== review.branch)) {
    throw new Error("ACTION_CHANGED");
  }
  return { location: locationOf(target), scriptId, revision: review.revision, jobId: crypto.randomUUID() };
}

export function actionResult(record: ActionRecord, status: ActionStatus | null): ActionRecord {
  if (!pendingAction(record)) return record;
  if (status === null) return { ...record, phase: "unknown" };
  if (!validState(status) || !sameAction(record, status) || typeof status.output !== "string" ||
    typeof status.truncated !== "boolean") throw new Error("ACTION_CHANGED");
  // 停止を記録した直後に終了した場合にも、次の段には進めない。
  const phase = record.phase === "stopping" && status.phase !== "unknown"
    ? pendingAction(status) ? "stopping" : "stopped" : status.phase;
  if (record.phase === phase) return record;
  return { ...record, phase, exitCode: status.exitCode };
}

async function call<T>(command: string, args: Record<string, unknown>) {
  if (!("__TAURI_INTERNALS__" in window)) throw new Error("ACTION_DESKTOP");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export async function getProjectActions(target: RoutineTarget) {
  return validateReview(await call<ProjectReview>("project_actions", { location: locationOf(target) }));
}

export const approveAction = (choice: ActionChoice, english: boolean) =>
  call<boolean>("project_action_approve", { choice, english });
export const launchAction = (choice: ActionChoice) => call<ActionStatus>("project_action_start", { choice });
export const getAction = (jobId: string) => call<ActionStatus | null>("project_action_status", { jobId });
export const stopAction = (jobId: string) => call<ActionStatus | null>("project_action_stop", { jobId });
