/**
 * 同じ会話の中の仕事の一覧（画面用・2026-12-21）。engine の記録から、仕事ごとの題・状態・担当を作る。
 * 画面と状態の言葉は呼び出し側が翻訳する（ここでは鍵だけを返す）。題は利用者に見せるので、伏せる判定は
 * 画面側の題の出し方（shareable）と同じにする。本文・依頼の中身は出さない。
 */
import { askLive, keepsAsks } from "./asks";
import { currentAwaiting, currentReports, isActive, stopPending } from "./jobs";
import type { Office, OfficeRun } from "./types";

/** 仕事の状態（設計 4 章：待機・判断待ち・配信待ち・実行・入力待ち・停止を区別する）。 */
export type JobViewState =
  | "deciding"      // 取りまとめ役が、新しい仕事か・どの仕事への指示かを判断している
  | "leadWorking"   // 取りまとめ役が進めている
  | "needsYou"      // 確認・質問で利用者を待っている
  | "waiting"       // 担当の報告を待っている
  | "ready"         // 報告がそろって、取りまとめ役に渡す順番を待っている
  | "held"          // 報告を預かっている（取りまとめ役の番が返事を終えずに閉じた。利用者が次に話しかけたときに渡す）
  | "cancelling"    // 取り消して、担当が止まったと確かめている
  | "stopping"      // 止めて、担当が止まったと確かめている
  | "stopped"       // 止めた（受け取った報告は預かっている）
  | "uncertain";    // 開き直しなどで、担当が止まったか確かめられなかった

export interface JobView {
  id: string;
  /** 一覧で選ばれている「いまの仕事」か */
  current: boolean;
  title?: string;
  /** 題に鍵らしい文字があり、伏せて出す */
  titlePrivate?: boolean;
  state: JobViewState;
  /** 報告を待っている担当（staff の id） */
  waitingFor: string[];
  /** 預かっている報告の数 */
  reports: number;
  /** 利用者がこの仕事だけを取り消せるか */
  canCancel: boolean;
}

/** 開いている仕事が2件以上・止めた仕事が残っている、のどちらかのときだけ一覧を出す（ふだんの会話は今までどおり）。 */
export function jobViews(run: OfficeRun, office: Office): JobView[] {
  const lead = office.staff.find((s) => s.lead);
  const leadRt = lead ? run.staff[lead.id] : undefined;
  const jobs = run.jobs ?? [];
  const views: JobView[] = [];
  // 利用者の答えを待っている確認・質問（出しているもの・出す順番を待っているもの）がある仕事。宛先が止まったものは数えない
  const asking = (job: string) => (run.asks ?? []).some((a) => a.route === "job" && a.job === job &&
    (a.state === "shown" || a.state === "held") && askLive(run, a));
  // 確認・質問だけが残っているいまの仕事も一覧に出す（利用者の答えを待っている）
  const currentWork = currentAwaiting(run).length > 0 || currentReports(run).length > 0 || keepsAsks(run, run.jobId);
  if (run.jobId && (currentWork || leadRt?.status === "working" || jobs.length)) {
    // 受け取り不明で戻した前の報告は、同じ担当への新しい依頼の報告として数えない
    const got = new Set(currentReports(run).filter((r) => !r.uncertain).map((r) => r.staffId));
    const waitingFor = currentAwaiting(run).filter((id) => !got.has(id));
    const state: JobViewState = leadRt?.status === "working" ? (run.leadTurn?.choices?.length ? "deciding" : "leadWorking")
      : asking(run.jobId) ? "needsYou" : waitingFor.length ? "waiting"
      : currentReports(run).length ? (run.holdDelivery ? "held" : "ready") : "leadWorking";
    views.push({ id: run.jobId, current: true, title: run.usage.title, titlePrivate: run.usage.titlePrivate, state,
      waitingFor, reports: new Set(currentReports(run).map((r) => r.staffId)).size, canCancel: true });
  }
  for (const job of jobs) {
    const reports = run.reports.filter((r) => r.job === job.id);
    const got = new Set(reports.filter((r) => !r.uncertain).map((r) => r.staffId));
    const waitingFor = isActive(job) ? job.staff.filter((id) => !got.has(id)) : [];
    const state: JobViewState = job.state === "cancelled" ? (!stopPending(run, job) && job.uncertain ? "uncertain" : "cancelling")
      : job.state === "stopped" ? (stopPending(run, job) ? "stopping" : job.uncertain ? "uncertain" : "stopped")
      : asking(job.id) ? "needsYou" : waitingFor.length ? "waiting" : job.held ? "held" : "ready";
    views.push({ id: job.id, current: false, title: job.title, titlePrivate: job.titlePrivate, state, waitingFor,
      reports: reports.length, canCancel: job.state !== "cancelled" });
  }
  return views.length >= 2 || jobs.length ? views : [];
}
