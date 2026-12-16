import { canSeparate } from "./projects";
import type { Office, OfficeRun } from "./types";
import type { WorktreeBase } from "../worktree";

// キーから開いた場合は、手元の同じブランチと記録が一意にそろった時だけ候補を出す。
export function localBranches(branch: string, bases: WorktreeBase[]) {
  const prefix = "refs/heads/";
  const current = prefix + branch;
  const local = bases.filter((b) => b.reference.startsWith(prefix));
  const head = local.find((b) => b.reference === current)?.commit;
  if (!branch || !head || new Set(local.map((b) => b.reference)).size !== local.length) {
    throw new Error("BRANCH_CHANGED");
  }
  return { branch, head, choices: local.filter((b) => b.reference !== current) };
}

export interface BranchPlan {
  workspace: string;
  root: string;
  branch: string;
  head: string;
  target: string;
  commit: string;
  update: boolean;
  files: string[];
  added: string[];
  removed: string[];
  canApply: boolean;
  reason: "" | "current" | "ahead" | "diverged" | "occupied" | "dirty" | "missing" |
    "collision" | "custom" | "hidden" | "unfinished";
}

export type ApplyBranch = (plan: BranchPlan) => Promise<void>;

/** 通常の作業場所でも、ブランチを初めて変更した時点から固定先の予定を区別する。 */
export function afterBranchChange(office: Office, plan: BranchPlan, now: number): Office {
  if (!office.workspace || office.workspace !== plan.workspace || office.worktree || !plan.canApply ||
      !plan.head || !plan.commit || !plan.branch || !plan.target) throw new Error("BRANCH_CHANGED");
  return {
    ...office, autoMode: false, autoLevel: "ask", updatedAt: now,
    localBranch: { original: office.localBranch?.original ?? plan.branch, current: plan.update ? plan.branch : plan.target },
  };
}

/** 手動でフォルダを往復しても、切り替えたブランチを登録前の状態に戻さない。 */
export function changeFolder(office: Office, workspace: string | null, now: number): Office {
  if (office.worktree) throw new Error("BRANCH_BUSY");
  if (office.workspace === workspace) return office;
  const previous = office.previousBranches ?? [];
  const saved = previous.find((item) => item.workspace === workspace);
  const retained = previous.filter((item) => item.workspace !== workspace && item.workspace !== office.workspace);
  if (office.workspace && office.localBranch) retained.push({ workspace: office.workspace, ...office.localBranch, visit: office.folderVisit });
  return {
    ...office, workspace, parkedWorktree: undefined, worktreeStart: undefined, autoMode: false, autoLevel: "ask", updatedAt: now,
    localBranch: saved && { original: saved.original, current: saved.current },
    previousBranches: retained.length ? retained : undefined,
    folderVisit: saved ? saved.visit : workspace ? crypto.randomUUID() : undefined,
  };
}

/** 閉じた会話にも前のブランチの接続番号が残るので、すべての作業先を Git 側で実体照合する。 */
export function branchNeighbors(office: Office, run: OfficeRun, saved: Office[], opened?: readonly string[]): string[] {
  const current = saved.filter((o) => o.id === office.id);
  if (!office.workspace || office.worktree || run.officeId !== office.id || !canSeparate(run) ||
      current.length !== 1 || JSON.stringify(current[0]) !== JSON.stringify(office) || !opened ||
      opened.filter((id) => id === office.id).length !== 1 ||
      opened.some((id) => !saved.some((o) => o.id === id))) throw new Error("BRANCH_BUSY");
  return saved.flatMap((o) => {
    if (o.id === office.id) return [];
    const path = o.worktree?.root ?? o.workspace;
    return path ? [path] : [];
  });
}
