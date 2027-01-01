import type { Locale } from "../i18n";
import { canCopyInstruction } from "./conversation-fork";
import { emptyRun, leadOf } from "./engine";
import { trimMoved } from "./older-rows";
import { officeT, type OfficeKey } from "./i18n";
import { canSeparate } from "./projects";
import type { BossMessage, Office, OfficeRun } from "./types";

export type FilePoint = { oid: string; workspace: string; visit: string; branch: string; root: string };
export interface FileReview {
  workspace: string;
  threadId: string;
  oid: string;
  reference: string;
  head: string;
  targetTree: string;
  currentTree: string;
  restore: string[];
  remove: string[];
  original: Record<string, string>;
}
export type Transcript = Pick<OfficeRun, "log" | "threads" | "deliveries" | "notices" | "inbox">;
export interface RewindCopy {
  at: number;
  before: Transcript;
  files: "unchanged" | "pending" | "restored" | "unknown" | "checked";
  safety?: string;
}

export function isOid(oid: unknown): oid is string {
  return typeof oid === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid);
}

export function filePoint(office: Office, oid: string): FilePoint {
  if (!isOid(oid) || !office.workspace) throw new Error("CHECKPOINT_MISSING");
  return { oid, workspace: office.workspace, visit: office.folderVisit ?? "",
    root: office.worktree?.root ?? "", branch: office.worktree?.branch ?? office.localBranch?.current ?? "" };
}

export function matchingPoint(office: Office, message: BossMessage) {
  const point = message.filePoint;
  if (!office.workspace || !isOid(point?.oid) || !point) return null;
  const current = filePoint(office, point.oid);
  return current.workspace === point.workspace && current.root === point.root &&
    current.visit === point.visit && current.branch === point.branch ? current : null;
}

export function canRewind(office: Office, run: OfficeRun) {
  const scheduled = run.routineResults?.[0]?.state;
  return run.officeId === office.id && !!leadOf(office) && !run.limitWait && !run.reports.length &&
    scheduled !== "running" && scheduled !== "waiting" && !run.log.some((m) => m.steering === "sending") &&
    canSeparate(run);
}

export function rewindNeighbors(office: Office, run: OfficeRun, saved: Office[], opened?: readonly string[]) {
  if (!canRewind(office, run) || !opened || opened.filter((id) => id === office.id).length !== 1 ||
      saved.filter((item) => item.id === office.id).length !== 1 ||
      JSON.stringify(saved.find((item) => item.id === office.id)) !== JSON.stringify(office) ||
      opened.some((id) => !saved.some((item) => item.id === id))) throw new Error("CHECKPOINT_BUSY");
  return saved.flatMap((item) => {
    const folder = item.worktree?.root || item.workspace;
    return item.id !== office.id && folder ? [folder] : [];
  });
}

export function rewindTarget(run: OfficeRun, id: string) {
  const matches = run.log.filter((m) => m.id === id);
  const target = matches[0];
  if (!id || matches.length !== 1 || target.kind !== "boss" || target.instruction !== true ||
      target.steering || !canCopyInstruction(target.text)) throw new Error("CHECKPOINT_CHANGED");
  return target;
}

export function matchesReview(review: FileReview, office: Office, message: BossMessage) {
  const point = matchingPoint(office, message);
  return !!point && review.threadId === office.id && review.workspace === point.workspace &&
    review.oid === point.oid && isOid(review.head) && isOid(review.currentTree) && isOid(review.targetTree) &&
    typeof review.reference === "string" && !!review.reference && Array.isArray(review.restore) &&
    Array.isArray(review.remove) && review.restore.length + review.remove.length <= 200 &&
    [...review.restore, ...review.remove].every((path) => typeof path === "string" && !!path);
}

export function transcript(run: Transcript): Transcript {
  const { log, deliveries, threads, notices, inbox } = run;
  return { log, deliveries, threads, notices, inbox };
}

// 表示中の履歴、使用量、予定や巻き戻しの控えはすべて保ち、再接続に使う番号だけを外す。
export function freshSession(office: Office, run: OfficeRun): OfficeRun {
  if (!canRewind(office, run) || Object.values(run.staff).some((s) => s.started)) throw new Error("CHECKPOINT_BUSY");
  const staff = Object.fromEntries(Object.entries(run.staff).map(([id, s]) =>
    [id, { ...s, memories: undefined, before: undefined, cliSessionId: null, sessionKey: undefined, cliPlace: undefined, context: undefined, latestInput: undefined, contextSize: undefined }]));
  return { ...run, staff, briefed: false };
}

// 表示する履歴を入れ替える。使用実績と予約結果は残し、全員の AI は次の送信時に新しく起動する。
export function rewindRun(office: Office, run: OfficeRun, id: string | null, at: number, locale: Locale, review?: FileReview): OfficeRun {
  if (!canRewind(office, run)) throw new Error("CHECKPOINT_BUSY");
  // 移し終えた行を先に外す。外す前の行へ戻すと、除いたはずの行が古い行として残る。
  run = { ...run, log: trimMoved(office.id, run.log) };
  const target = id === null ? undefined : rewindTarget(run, id);
  if (review && (!target || !matchesReview(review, office, target))) throw new Error("CHECKPOINT_CHANGED");
  const base = emptyRun(office);
  const previous = run.rewind;
  if (!target && !previous) throw new Error("CHECKPOINT_MISSING");
  const before = transcript(run);
  let visible: Transcript;
  if (target) {
    const earlier = (item: { at: number }) => item.at < target.at;
    visible = {
      log: run.log.slice(0, run.log.indexOf(target)),
      threads: Object.fromEntries(Object.entries(run.threads ?? {}).map(([key, rows]) => [key, rows.filter(earlier)])),
      deliveries: run.deliveries.filter(earlier),
      notices: run.notices.filter(earlier),
      // 相談に付いた、戻る時点より後の返事も控えにだけ残す。
      inbox: run.inbox.filter(earlier).map((item) => item.replyAt !== null && item.replyAt >= target.at
        ? { ...item, reply: null, replyAt: null } : item),
    };
  } else {
    visible = transcript(previous!.before);
  }
  if (target) {
    const note: BossMessage = { kind: "system", staffId: null, at, id: "rewind." + at,
      text: officeT("rewind.restarted", locale), rewindDraft: target.text };
    // 本体の最初の行まで戻したときは、そこからもっと古い行へつなぐ。つながりが無ければ、戻った先の時刻を残す（別の流れの行へつながない）。
    if (!visible.log.length) Object.assign(note, target.after ? { after: target.after } : { since: target.at });
    visible.log = [...visible.log, note];
  }
  for (const [key, staff] of Object.entries(base.staff)) {
    staff.placement = run.staff[key]?.placement;
    if (run.staff[key]?.status === "done") staff.status = "done";
  }
  return {
    ...base, ...visible, usage: run.usage, autoApprovals: run.autoApprovals, autoAnswers: run.autoAnswers,
    autoLog: run.autoLog, routineResults: run.routineResults, history: run.history, limits: run.limits, screens: run.screens,
    // 取り込んだ会話の過去の発言。会話の番号は外れるので、AI が知らないことは画面が伝える。
    importedChat: run.importedChat,
    // 未送信の指示は時点を戻しても自動送信せず、本人が読み直せるまま保つ。
    pausedRequests: run.pausedRequests,
    ...(run.waitingFiles && { waitingFiles: { ...run.waitingFiles, state: "reselect" as const, before: 0 } }),
    rewind: { at, before, files: review ? "pending" : previous?.files ?? "unchanged",
      ...(!review && previous?.safety ? { safety: previous.safety } : {}) },
  };
}

export function rewindError(error: unknown): OfficeKey {
  const code = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "CHECKPOINT_TEXT": return "fork.long";
    case "CHECKPOINT_DRAFT": return "fork.keep";
    case "CHECKPOINT_UNCERTAIN": return "rewind.uncertain";
    case "CHECKPOINT_EDITOR": return "rewind.editor";
    case "CHECKPOINT_TERMINAL": return "rewind.terminal";
    case "BRANCH_SHARED": return "rewind.shared";
    case "CHECKPOINT_HEAD": return "rewind.head";
    case "CHECKPOINT_GIT": return "rewind.git";
    case "CHECKPOINT_MISSING": return "rewind.missing";
    case "CHECKPOINT_CHANGED": return "rewind.changed";
    case "CHECKPOINT_SAVE": return "rewind.storage";
    case "ACTION_BUSY": case "CHECKPOINT_BUSY": case "CLEANUP_BUSY": case "HANDOFF_BUSY": case "BRANCH_BUSY": case "BRANCH_STOP": return "rewind.busy";
    default: return "rewind.failed";
  }
}
