// T3 Code 64fe9a63 apps/server/src/mcp/toolkits/project/tools.ts の ProjectDeleteTool を参照。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { activeProjectJobs } from "../project-jobs";
import { STORAGE_KEY_V2 } from "../routines";
import { finished, readWorkflows } from "../workflow";
import { sameConversations } from "../worktree-cleanup";
import { canSeparate, groupProjects } from "./projects";
import type { ProjectProposal } from "./project-tools";
import { hasPendingStop } from "./session-stop";
import { isRunCurrent, repairRun, savedConversation } from "./store";
import type { Office, OfficeRun } from "./types";

function idle(run: OfficeRun) {
  const state = run.routineResults?.[0]?.state;
  return canSeparate(run) && !run.reports.length && (!run.limitWait || !!run.limitWait.claimedAt) &&
    state !== "running" && state !== "waiting";
}

function heldByWorkflow(ids: Set<string>) {
  return readWorkflows().some((r) => !finished(r) && ids.has(r.target.id));
}

/** 終わっていない手順が、案に載った会話を宛先にしているか。読めないときは false（理由を言い切れない）。 */
export function workflowHolds(members: Office[]) {
  try { return heldByWorkflow(new Set(members.map((o) => o.id))); } catch { return false; }
}

// 実行中の記録を「再起動後は停止」と読み替えない。保存されていない現在の会話も照合する。
export function removableProject(offer: ProjectProposal, saved: Office[], current: OfficeRun, opened?: readonly string[]) {
  if (offer.action !== "close" || offer.source.id !== current.officeId) return null;
  const group = groupProjects(saved).find((g) => g.conversations.some((o) => o.id === current.officeId));
  return group && sameConversations(group.conversations, offer.members) ? idleProject(group.id, saved, current, opened) : null;
}

/**
 * プロジェクトの会話が全部止まっていて、予定や別の窓も使っていないときだけ返す。一覧から外す・場所を替える前に使う。
 * parked は、別フォルダから戻した会話があってもよいか（場所を替えるときは、そのつながりを外す）。
 */
export function idleProject(id: string, saved: Office[], current: OfficeRun, opened?: readonly string[], parked = false) {
  if (!opened || !isRunCurrent(current.officeId) || !idle(current)) return null;
  const group = groupProjects(saved).find((g) => g.id === id);
  if (!group?.workspace || new Set(saved.map((o) => o.id)).size !== saved.length) return null;
  const ids = new Set(group.conversations.map((o) => o.id));
  try {
    // 「選択中の会話」宛の予定も、別の会話で実行されないよう解除前に止めてもらう。
    const raw = localStorage.getItem(STORAGE_KEY_V2) ?? localStorage.getItem("unicrew.routines.v1") ?? "[]";
    const routines: unknown = JSON.parse(raw);
    if (!Array.isArray(routines) || routines.some((r) => !r || typeof r.enabled !== "boolean" ||
        (r.enabled && (typeof r.target?.id !== "string" || ids.has(r.target.id))))) return null;
    // 終わっていない手順（予約済みを含む）が宛先にしている会話も外さない。戻した後に予約が動き出すため。
    if (heldByWorkflow(ids)) return null;
    // 作業場所のコマンドは AI が止まっていても動き続け、前のフォルダに書き込む。
    if (activeProjectJobs().some((job) => ids.has(job.target.id))) return null;
    for (const o of group.conversations) {
      if (hasPendingStop(o.id) || o.worktree || (o.parkedWorktree && !parked) ||
          opened.filter((id) => id === o.id).length !== (o.id === current.officeId ? 1 : 0)) return null;
      const data = savedConversation(o);
      if (data === null) continue;
      if (!data) return null;
      const record = repairRun(JSON.parse(data), o);
      if (!record || !idle(record)) return null;
    }
    return group;
  } catch { return null; }
}
