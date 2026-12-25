import { worktreeBranch, type WorktreeOptions } from "../worktree";
import type { Office } from "./types";
import { projectKey } from "../project-settings";
import { hasProviderWork } from "./provider-tasks";
import { pendingStaff } from "./jobs";

export interface Project {
  id: string;
  workspace: string | null;
  conversations: Office[];
}

/** 同じフォルダかどうかを比べる番号。 */
export function folderProject(folder: string) {
  return "folder:" + projectKey(folder, { caseInsensitive: /^[a-z]:[\\/]|^\\\\/i.test(folder) });
}

/** フォルダが同じなら一つのプロジェクト。会話番号・権限・担当の名簿は混ぜない。 */
export function groupProjects(list: Office[]): Project[] {
  const projects = new Map<string, Project>();
  for (const conversation of list) {
    const folder = conversation.worktree?.source ?? conversation.workspace;
    const workspace = typeof folder === "string" && folder.trim() ? folder : null;
    const id = workspace ? folderProject(workspace) : "unassigned:" + conversation.id;
    const project = projects.get(id) ?? { id, workspace, conversations: [] };
    project.conversations.push(conversation);
    projects.set(id, project);
  }
  return [...projects.values()];
}

/** 新しい作業場所には役割だけ引き継ぐ。会話・許可・実行中の仕事は引き継がない。 */
export function isolatedConversation(source: Office, id: string, title: string,
  location: { path: string; workspace: string; branch: string; start?: string; sourceBranch?: string | null;
    modules?: import("../worktree-modules").ModuleSetup }, now: number, options: WorktreeOptions = {}): Office {
  if (!source.workspace || source.worktree || !location.workspace || !location.path ||
      location.branch !== worktreeBranch(id, options) || location.workspace === source.workspace) {
    throw new Error("WORKTREE_CHANGED");
  }
  return {
    id, name: title.trim() || location.branch, workspace: location.workspace,
    ...(location.start ? { worktreeStart: { start: location.start, sourceBranch: location.sourceBranch ?? null,
      ...(location.modules ? { modules: location.modules } : {}) } } : {}),
    worktree: { root: location.path, source: source.workspace, branch: location.branch },
    theme: source.theme, tagline: "", autoLevel: "ask", autoMode: false,
    agentNumbers: source.agentNumbers && { ...source.agentNumbers },
    staff: source.staff.map((s) => ({ ...s })), departments: source.departments.map((d) => ({ ...d })),
    createdAt: now, updatedAt: now,
  };
}

export function needsFileCheck(run: import("./types").OfficeRun) {
  return run.rewind?.files === "pending" || run.rewind?.files === "unknown";
}

/** 会話を離れると止まる AI がいるか。 */
export function working(run: import("./types").OfficeRun) {
  return run.busy || !!run.awaiting.length || !!run.permissions.length || Object.values(run.staff).some(hasProviderWork);
}

/** 会話を離れると失う物があるか。確認や質問を待つだけなら、札が残るので失わない。 */
export function losesWork(run: import("./types").OfficeRun) {
  return working(run) || !!run.pending?.length;
}

export function canSeparate(run: import("./types").OfficeRun) {
  // 報告を預かっている間に報告を返し終えた担当は、待つものに数えない（預かった報告だけなら定期実行を受け付ける）
  return !run.deviceMove && !needsFileCheck(run) && !run.busy && !pendingStaff(run).length && !run.approval && !run.permissions.length && !run.pending?.length
    && !run.log.some((m) => m.kind === "question" && !m.answered)
    && Object.values(run.staff).every((s) => !hasProviderWork(s) && (s.status === "idle" || s.status === "done"));
}
