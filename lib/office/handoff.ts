import { projectKey } from "../project-settings";
import { beginFreshJob } from "./engine";
import { canSeparate } from "./projects";
import type { Office, OfficeRun, StaffRuntime } from "./types";

// 手動送信は反映中に開いた別窓からも届く。引き渡しが済んでから、送信先の変更を再確認する。
const HANDOFF_LOCK = "unicrew.handoff";

export function withHandoffLock(task: () => Promise<void>) {
  if (!navigator.locks) throw new Error("HANDOFF_BUSY");
  return navigator.locks.request(HANDOFF_LOCK, { ifAvailable: true }, (lock) => {
    if (!lock) throw new Error("HANDOFF_BUSY");
    return task();
  });
}

export async function waitForHandoff() {
  if (typeof navigator !== "undefined" && navigator.locks) {
    await navigator.locks.request(HANDOFF_LOCK, { mode: "shared" }, () => undefined);
  }
}

export type WorktreePair = NonNullable<Office["worktree"]> & { workspace: string };
export interface HandoffPreview {
  pair: WorktreePair;
  branch: string;
  head: string;
  worktreeHead: string;
  base: string;
  files: string[];
  additions: string[];
  untracked: number;
  patch: string;
  canApply: boolean;
  reason: "" | "empty" | "unsupported" | "dirty" | "conflict" | "unfinished";
}

export type HandoffAction = (pair: WorktreePair, action: { move: true } | { queue: true } | { apply: HandoffPreview }) => Promise<void>;

export function handoffPair(office: Office): WorktreePair | null {
  if (!office.workspace || (office.worktree && office.parkedWorktree)) return null;
  const pair = office.worktree ? { ...office.worktree, workspace: office.workspace } : office.parkedWorktree;
  if (!pair || (!office.worktree && pair.source !== office.workspace)) return null;
  const { source, workspace, branch, root } = pair;
  if (source === workspace || ![source, workspace, branch, root].every((s) => typeof s === "string" && s.trim())) return null;
  return { source, workspace, branch, root };
}

export function moveConversation(office: Office, now: number): Office {
  const pair = handoffPair(office);
  if (!pair) throw new Error("HANDOFF_LOCATION");
  const { source, workspace, branch, root } = pair;
  return {
    ...office, autoMode: false, autoLevel: "ask", updatedAt: now,
    ...(office.worktree ? { workspace: source, worktree: undefined, parkedWorktree: pair,
      folderVisit: office.localBranch ? office.folderVisit : crypto.randomUUID() }
      : { workspace, worktree: { source, root, branch }, parkedWorktree: undefined }),
  };
}

/**
 * 表示用の会話、下書き、実績は残し、前の作業場所で使った AI には接続し直さない。
 * keep は、フォルダを選び直しただけのとき。元のフォルダに戻せば続きから話せるよう、会話の番号を残す（別のフォルダでは使われない）。
 */
export function relocatedRun(run: OfficeRun, keep = false): OfficeRun {
  const staff: Record<string, StaffRuntime> = {};
  for (const [id, s] of Object.entries(run.staff)) {
    staff[id] = { ...s, started: false, status: "idle", task: null, bubble: null, draft: "", tools: {},
      turnAt: null, turnIn: 0, turnOut: 0, context: undefined, latestInput: undefined, contextSize: undefined,
      ...(keep ? {} : { memories: undefined, cliSessionId: null, sessionKey: undefined, cliPlace: undefined, before: undefined, forgot: s.forgot || !!s.cliSessionId || undefined }) };
  }
  // 止めた仕事の報告は残す（「続きを頼むと、取りまとめ役に渡します」と案内している）。ほかの報告は、次の場所の仕事に混ぜない。
  const stopped = new Set(run.jobs?.flatMap((job) => job.state === "stopped" ? job.id : []));
  return beginFreshJob({ ...run, staff, briefed: false, reports: run.reports.filter((r) => r.job && stopped.has(r.job)) });
}

/** 開いたままの別窓と、裏で動く予定が使っている場所だけを調べる。 */
export function handoffNeighbors(office: Office, pair: WorktreePair, run: OfficeRun, saved: Office[], opened?: readonly string[]) {
  const current = saved.filter((o) => o.id === office.id);
  if (run.officeId !== office.id || !canSeparate(run) || current.length !== 1 ||
      JSON.stringify(current[0]) !== JSON.stringify(office) || JSON.stringify(handoffPair(office)) !== JSON.stringify(pair) ||
      !opened || opened.filter((id) => id === office.id).length !== 1) throw new Error("HANDOFF_BUSY");
  const key = (path: string) => projectKey(path, { caseInsensitive: true });
  const roots = [key(pair.source), key(pair.root)];
  const others: string[] = [];
  for (const id of opened) {
    if (id === office.id) continue;
    const list = saved.filter((o) => o.id === id);
    if (list.length !== 1) throw new Error("HANDOFF_BUSY");
    const path = list[0].worktree?.root ?? list[0].workspace;
    if (!path) continue;
    const dir = key(path);
    if (roots.some((root) => root === dir || dir.startsWith(root + "/") || root.startsWith(dir + "/"))) {
      throw new Error("HANDOFF_BUSY");
    }
    others.push(path);
  }
  return others;
}

/** 別フォルダを初めて作ったときも、保管済みの組を往復する場合と同じ照合を通す。 */
export function attachWorktree(source: Office, created: Office, run: OfficeRun, saved: Office[], opened: readonly string[], now: number) {
  const pair = handoffPair(created);
  const matches = saved.filter((o) => o.id === source.id);
  if (!pair || !created.worktree || source.worktree || source.parkedWorktree || source.workspace !== pair.source ||
      created.id === source.id || created.worktreeStart?.modules?.complete === false || matches.length !== 1 ||
      JSON.stringify(matches[0]) !== JSON.stringify(source) ||
      saved.some((item) => item.id === created.id || item.worktree?.root === pair.root || item.parkedWorktree?.root === pair.root)) {
    throw new Error("HANDOFF_BUSY");
  }
  // 目的地の準備が整うまで、元の会話に別フォルダの参照を書き込まない。
  const candidate: Office = { ...source, parkedWorktree: pair,
    worktreeStart: created.worktreeStart && { ...created.worktreeStart, folderId: created.id } };
  const prepared = saved.map((o) => o.id === source.id ? candidate : o);
  const neighbors = handoffNeighbors(candidate, pair, run, prepared, opened);
  return { pair, neighbors, next: moveConversation(candidate, now) };
}
