import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Office } from "./office/types";

/** 名前の変更は許す。フォルダ・会話・作業用のブランチを変えたときは自動で別の場所へ送らない。 */
export type RoutineTarget = {
  id: string;
  name: string;
  workspace: string;
  root: string | null;
  branch: string | null;
  localBranch?: string;
  folderVisit?: string;
  connections?: string;
};

/** 予定の登録時に、表示中の会話をもとに別の作業場所を一度だけ用意する。 */
export type CreateRoutineWorkspace = (source: RoutineTarget, title: string) => Promise<RoutineTarget | "cancelled" | null>;

export function isRoutineTarget(value: unknown): value is RoutineTarget {
  if (!value || typeof value !== "object") return false;
  const t = value as Partial<RoutineTarget>;
  const present = (v: unknown) => typeof v === "string" && v.trim() !== "";
  return present(t.id) && typeof t.name === "string" && present(t.workspace) &&
    (t.connections === undefined || (typeof t.connections==="string" && /^[a-f0-9]{64}$/.test(t.connections))) &&
    (t.folderVisit === undefined || (t.root === null && present(t.folderVisit))) &&
    (t.localBranch === undefined || (t.root === null && present(t.localBranch))) &&
    ((t.root === null && t.branch === null) || (present(t.root) && present(t.branch)));
}

export function targetOf(office: Office): RoutineTarget | null {
  const local = !office.worktree && office.localBranch;
  const profiles=office.staff?.filter(s=>s.cliProfile!==undefined).map(s=>[s.id,s.provider,s.cliProfile]);
  const target = { id: office.id, name: office.name, workspace: office.workspace,
    ...(profiles?.length ? {connections:bytesToHex(sha256(utf8ToBytes(JSON.stringify(profiles))))} : {}),
    ...(!office.worktree && office.folderVisit ? { folderVisit: office.folderVisit } : {}),
    ...(local && local.current !== local.original ? { localBranch: local.current } : {}),
    root: office.worktree ? office.worktree.root : null, branch: office.worktree ? office.worktree.branch : null };
  return isRoutineTarget(target) ? target : null;
}

export function sameTarget(a: RoutineTarget, b: RoutineTarget | null): boolean {
  return !!b && a.id === b.id && a.workspace === b.workspace && a.root === b.root && a.branch === b.branch && a.localBranch === b.localBranch && a.folderVisit === b.folderVisit && a.connections === b.connections;
}
