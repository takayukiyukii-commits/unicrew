import { loadSettings } from "./storage";
import { checkWorktree } from "./tauri";
import { withHandoffLock } from "./office/handoff";
import { canRunProjectAction, loadOffices } from "./office/store";
import { isRoutineTarget, sameTarget, targetOf, type RoutineTarget } from "./routine-target";
import { openConversationIds, withRoutineTurn } from "./routine-delivery";
import { actionIdentity, actionResult, approveAction, chooseAction, getAction, launchAction, pendingAction,
  sameAction, stopAction, validActionRecord, type ActionRecord, type ActionStatus, type ProjectReview } from "./project-actions";
import { assertCurrent, currentCode, finished, prepareCode, readWorkflows, saveWorkflows,
  settleCode, WORKFLOWS_KEY, type WorkflowRun } from "./workflow";
import { WORKFLOW_CHANGED } from "./workflow-schedule";

export const PROJECT_JOBS = "unicrew.projectJobs.v1";
export const JOBS_CHANGED = "unicrew:project-jobs";
export type ProjectJob = { target: RoutineTarget; record: ActionRecord; workflow?: string };

export function projectJobs(): ProjectJob[] {
  const entries: ProjectJob[] = JSON.parse(localStorage.getItem(PROJECT_JOBS) ?? "[]");
  if (!Array.isArray(entries) || entries.some((job) => !job || !isRoutineTarget(job.target) ||
    !validActionRecord(job.record) || job.workflow !== undefined) ||
    new Set(entries.map((j) => j.record.jobId)).size !== entries.length) throw new Error("ACTION_HISTORY");
  return entries;
}

function workflowJob(r?: WorkflowRun): ProjectJob | undefined {
  if (!r || finished(r)) return;
  const record = currentCode(r);
  if (record && pendingAction(record)) return { record, target: r.target, workflow: r.id };
}

export function activeProjectJobs() {
  const items = projectJobs().filter((j) => pendingAction(j.record));
  const item = localStorage.getItem(WORKFLOWS_KEY) && workflowJob(readWorkflows()[0]);
  if (item) items.push(item);
  return items;
}

function saveProject(before: ProjectJob[], next: ProjectJob[]) {
  if (JSON.stringify(before) !== JSON.stringify(projectJobs())) throw new Error("ACTION_HISTORY");
  localStorage.setItem(PROJECT_JOBS, JSON.stringify(next));
  window.dispatchEvent(new Event(JOBS_CHANGED));
}

function saveStep(runs: WorkflowRun[], next: WorkflowRun) {
  if (next === runs[0]) return;
  saveWorkflows(runs, [next, ...runs.slice(1)]);
  window.dispatchEvent(new Event(WORKFLOW_CHANGED));
}

function verifyTarget(target: RoutineTarget, opened: readonly string[] | undefined, runs?: WorkflowRun[]) {
  if (opened?.filter((id) => id === target.id).length !== 1) throw new Error("ACTION_WINDOW");
  const list = loadOffices();
  const current = list.find((o) => o.id === target.id);
  if (!current || !sameTarget(target, targetOf(current))) throw new Error("ACTION_CHANGED");
  if (!canRunProjectAction(current) || activeProjectJobs().some((j) => j.target.id === target.id)) {
    throw new Error("ACTION_BUSY");
  }
  if (runs) {
    if (loadSettings().workflows !== true || !runs[0] || !sameTarget(target, runs[0].target)) throw new Error("ACTION_CHANGED");
    assertCurrent(runs);
  }
  return list.filter((o) => o.id !== current.id).flatMap((o) => o.worktree?.root || o.workspace || []);
}

// 画面に出して確認した後でだけ呼ぶ。人の返事を待つ間は他の窓の保存を止めない。
// ファイル・フォルダ・ブランチは実行側でも検査。履歴の保存ができなければ起動しない。
export async function runProjectAction(target: RoutineTarget, review: ProjectReview, scriptId: string,
  english: boolean, live: () => boolean, runs?: WorkflowRun[]) {
  const choice = chooseAction(target, review, scriptId);
  await withRoutineTurn((opened) => verifyTarget(target, opened, runs));
  if (!live() || await approveAction(choice, english) !== true) return false;
  await withHandoffLock(() => withRoutineTurn(async (opened) => {
    const others = verifyTarget(target, opened, runs);
    if (target.root && target.branch) {
      await checkWorktree(target.workspace, target.root, target.branch, others);
      if (JSON.stringify(verifyTarget(target, await openConversationIds(), runs)) !== JSON.stringify(others)) throw new Error("ACTION_CHANGED");
    }
    if (!live()) throw new Error("ACTION_CHANGED");
    const now = Date.now();
    const record: ActionRecord = { ...actionIdentity(choice), startedAt: now, exitCode: null, phase: "running" };
    if (runs) saveStep(runs, prepareCode(runs[0], choice, now));
    else {
      const jobs = projectJobs();
      const keep = jobs.filter((j) => pendingAction(j.record));
      const recent = jobs.filter((j) => !pendingAction(j.record)).slice(0, 63);
      saveProject(jobs, [{ record, target }, ...keep, ...recent]);
    }
    try {
      const status = await launchAction(choice);
      if (!status || !sameAction(choice, status) || status.phase !== "running") throw new Error("ACTION_HISTORY");
    } catch (error) {
      // 起動していないと実行側が確定できた場合だけ再試行を許す。
      // 通信が切れた場合は、通常の照合で結果が分かるまで進めない。
      if (typeof error === "string" && /^ACTION_(APPROVAL|CHANGED|BUSY|INVALID|LAUNCH|TRUST|MISSING|FOLDER)$/.test(error)) {
        applyResult({ record, target, workflow: runs?.[0].id }, {
          ...actionIdentity(record), phase: "failed", exitCode: null, truncated: false, output: "",
        });
      }
      throw error;
    }
  }));
  return true;
}

function applyResult(job: ProjectJob, result: ActionStatus | null) {
  if (job.workflow !== undefined) {
    const runs = readWorkflows();
    const live = workflowJob(runs[0]);
    if (live?.workflow !== job.workflow || !sameAction(live.record, job.record)) throw new Error("ACTION_HISTORY");
    saveStep(runs, settleCode(runs[0], result));
  } else {
    const all = projectJobs();
    const live = all.find((j) => sameAction(j.record, job.record));
    if (!live) throw new Error("ACTION_HISTORY");
    const record = actionResult(live.record, result);
    if (record !== live.record) saveProject(all, all.map((j) => j === live ? { ...j, record } : j));
  }
}

// 結果確認は読むだけ。再起動して実行先が見つからない場合も、再び起動することはない。
export async function refreshProjectJobs() {
  return withRoutineTurn(async () => {
    for (const job of activeProjectJobs()) {
      applyResult(job, await getAction(job.record.jobId));
    }
    return activeProjectJobs();
  });
}

export async function stopProjectJob(job: ProjectJob) {
  return withRoutineTurn(async () => {
    const live = activeProjectJobs().find((j) => sameAction(j.record, job.record) && job.workflow === j.workflow
      && sameTarget(job.target, j.target));
    if (!live) throw new Error("ACTION_HISTORY");
    const status = await stopAction(live.record.jobId);
    // 終了と停止が重なった場合も後続の段は開始しない。
    if (status && status.phase !== "unknown" && !pendingAction(status)) {
      applyResult(live, { ...status, phase: "stopped" });
    } else applyResult(live, status);
  });
}
