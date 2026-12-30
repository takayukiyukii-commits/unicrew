/**
 * 取りまとめ役の確認・質問の正本（2026-12-22 作り直し）。
 *
 * - 確認・質問は、作った時点の宛先（仕事の番号・版・番）を固定した ask として保存する。宛先は振り分けの結果から取り、
 *   あとで本文・最新の質問・AI の書き直しから付け替えない。
 * - 画面の確認の枠（run.approval）と質問の行（log の kind=question の answered）は、ここから導く写し（viewAsks）。
 * - 提示は会話全体で1件ずつ。答え・OK は ask の番号で受け付け、宛先の仕事・版がいまも同じときだけ渡す。
 * - 渡した番が返事を終えずに閉じたら unknown。アプリは自動で送り直さない（利用者が対象を選んで送り直す）。
 */
import type { Approval, BossMessage, OfficeAsk, OfficeJob, OfficeRun } from "./types";

/** 渡さずに残す記録（unknown・unassigned・closed）を残しておく数（新しいものから）。 */
export const MAX_ASK_RECORDS = 20;

/** 渡し終えていない（仕事を待たせる）状態。answered は渡す候補なので、報告の受け渡しでは待ちに数えない。 */
const WAITING = new Set<OfficeAsk["state"]>(["held", "shown", "sending"]);

/** 返事待ちの間の受け付けで、仕事に番号を付けている会話か（番号の無い会話は仕事が1つだけ）。 */
export function numbered(run: OfficeRun): boolean {
  return !!run.jobId || !!run.jobs?.length || !!run.jobRev;
}

/** いま生きている宛先か（同じ仕事・同じ版で、止めても取り消してもいない）。 */
export function askLive(run: OfficeRun, ask: OfficeAsk): boolean {
  if (ask.route === "triage") return true;
  // 閉じた番号の無い仕事の答え（ended）は、あとで番号が付いても、どの仕事にも渡さない
  if (ask.ended) return false;
  if (ask.job === undefined) return run.jobId === undefined && (run.jobRev ?? 0) === ask.rev;
  if (ask.job === run.jobId) return (run.jobRev ?? 0) === ask.rev;
  const job = run.jobs?.find((j) => j.id === ask.job);
  return !!job && !job.state && (job.rev ?? 0) === ask.rev;
}

/**
 * 振り分けの質問の候補を、いまの状態で選べる並びにする（止まった・取り消した候補は、並びを保ったまま選べない印 gone-番号）。
 * 答えを渡す番の候補（turnPlan.choices）と、書き込む直前の照合の両方で使う。
 */
export function triageChoices(run: OfficeRun, ask: OfficeAsk): string[] {
  const live = (c: { job: string; rev: number }) => (c.job === run.jobId ? (run.jobRev ?? 0) === c.rev
    : !!run.jobs?.some((j) => j.id === c.job && j.state !== "cancelled" && (j.rev ?? 0) === c.rev));
  return (ask.choices ?? []).map((c, i) => (live(c) ? c.job : `gone-${i}`));
}

/**
 * 渡している途中の答えを、書き込む直前に渡してよいか。仕事の質問は宛先の仕事と版が同じこと。
 * 振り分けの質問は、答えを渡す番に決めた候補の並び（leadTurn・turnPlan の choices）が、いまも同じこと（確認を待つ間に候補が取り消された・付け替えられたら渡さない）。
 */
export function sendingLive(run: OfficeRun, ask: OfficeAsk): boolean {
  if (ask.route !== "triage") return askLive(run, ask);
  const now = triageChoices(run, ask);
  // 答えを渡す番に決めた並び（送る番を作ると turnPlan は leadTurn に移る）
  const planned = (run.leadTurn?.answers?.includes(ask.id) ? run.leadTurn.choices : run.turnPlan?.choices) ?? [];
  return now.length === planned.length && now.every((c, i) => c === planned[i]);
}

/** その仕事（undefined＝番号の無い仕事・いまの仕事）の ask か。 */
export function askOf(run: OfficeRun, ask: OfficeAsk, job: string | undefined): boolean {
  if (ask.route === "triage") return false;
  return (ask.job ?? undefined) === job;
}

/** その仕事が利用者の答えを待っているか（未提示・提示中・渡している途中）。 */
export function jobWaits(run: OfficeRun, job: string | undefined): boolean {
  return !!run.asks?.some((a) => WAITING.has(a.state) && askOf(run, a, job));
}

/** 提示中の ask。 */
export function shownAsk(run: OfficeRun): OfficeAsk | undefined {
  return run.asks?.find((a) => a.state === "shown");
}

/** その仕事へ渡せる答え（回答済みで、まだ渡していないもの。作った順）。 */
export function answersFor(run: OfficeRun, job: string | undefined): OfficeAsk[] {
  // 宛先の仕事・版がいまも同じものだけ（付け替え・取り消しで版が進んだ仕事へ、古い版への答えを渡さない）
  return (run.asks ?? []).filter((a) => a.state === "answered" && a.route === "job" && askOf(run, a, job) && askLive(run, a));
}

/** ほかの仕事を止めずに、その仕事の ask だけを待つ会話か。番号の無い会話では、仕事が1つなので会話全体の待ちになる。 */
export function anyWaiting(run: OfficeRun): boolean {
  return !!run.asks?.some((a) => WAITING.has(a.state));
}

/** ask だけを残している（担当も報告も無い）仕事も止めて置くか。 */
export function keepsAsks(run: OfficeRun, job: string | undefined): boolean {
  return !!run.asks?.some((a) => (WAITING.has(a.state) || a.state === "answered") && askOf(run, a, job));
}

/** 正本を書き換える（ask の番号で1件）。 */
export function updateAsk(run: OfficeRun, id: string, patch: Partial<OfficeAsk>): OfficeRun {
  if (!run.asks?.some((a) => a.id === id)) return run;
  return { ...run, asks: run.asks.map((a) => (a.id === id ? { ...a, ...patch } : a)) };
}

/** 本人が仕事を止めた：出している質問に印を付ける。止まっている仕事を取り消したときも、もう1回と数える。job は、その仕事だけを止めたとき。 */
export function markStopped(run: OfficeRun, job?: string): OfficeRun {
  const hit = (a: OfficeAsk) => a.state === "shown" && a.kind === "question" && (job === undefined || a.job === job);
  if (!run.asks?.some(hit)) return run;
  return { ...run, asks: run.asks.map((a) => (hit(a) ? { ...a, stopped: (a.stopped ?? 0) + 1 } : a)) };
}

/** 正本から外す（渡し終えた・取り消した）。記録の行は会話の記録に残っている。 */
export function removeAsks(run: OfficeRun, ids: ReadonlySet<string>): OfficeRun {
  if (!run.asks?.some((a) => ids.has(a.id))) return run;
  const asks = run.asks.filter((a) => !ids.has(a.id));
  // 外した質問の行は閉じる（開いたまま残すと、前の版の質問として読み直してしまう）
  const next = { ...run, log: run.log.map((m) => m.kind === "question" && !m.answered && ids.has(m.id) ? { ...m, answered: true } : m) };
  if (asks.length) next.asks = asks; else delete next.asks;
  return next;
}

/** 宛先の決まらない記録が増えすぎたら古いものから外す（渡す候補・待ちは外さない）。 */
/**
 * 上限で切ってよい記録か。unknown（届いたか分からない答え）は、本人が送り直すか確かめるまで残す
 * （ほかの記録が増えたことで、利用者の答えを黙って消さない）。切るのは unassigned・closed だけ。
 */
const trimmable = (a: OfficeAsk) => a.state === "unassigned" || a.state === "closed";

export function trimAskRecords(run: OfficeRun): OfficeRun {
  const records = (run.asks ?? []).filter(trimmable);
  if (records.length <= MAX_ASK_RECORDS) return run;
  return removeAsks(run, new Set(records.slice(0, records.length - MAX_ASK_RECORDS).map((a) => a.id)));
}

function approvalOf(ask: OfficeAsk, prev: Approval | null): Approval {
  if (prev && prev.id === ask.id) return prev;
  return { id: ask.id, staffId: ask.staffId, title: ask.text, body: ask.body ?? "", file: ask.file ?? null, at: ask.at };
}

/**
 * 写しを正本から作る。提示中の確認だけを run.approval に置き、ask の質問の行は、提示中のときだけ未回答にする。
 * 記録の上限で提示中の質問の行が押し出されていたら、同じ番号で行を補う。ask に無い行（定期実行の結果の行など）は触らない。
 */
export function viewAsks(run: OfficeRun): OfficeRun {
  const asks = run.asks ?? [];
  const byId = new Map(asks.map((a) => [a.id, a]));
  const shownApproval = asks.find((a) => a.state === "shown" && a.kind === "approval");
  const approval = shownApproval ? approvalOf(shownApproval, run.approval) : null;
  let changed = approval !== run.approval;
  const log: BossMessage[] = run.log.map((m) => {
    if (m.kind !== "question") return m;
    const a = byId.get(m.id);
    if (!a) return m;
    const answered = a.state !== "shown";
    if (m.answered === answered) return m;
    changed = true;
    return { ...m, answered };
  });
  const shownQ = asks.find((a) => a.state === "shown" && a.kind === "question");
  if (shownQ && !log.some((m) => m.id === shownQ.id)) {
    log.push({ id: shownQ.id, kind: "question", staffId: shownQ.staffId, text: shownQ.text, at: shownQ.at, answered: false,
      ...(shownQ.agent ? { agent: shownQ.agent } : {}) });
    changed = true;
  }
  return changed ? { ...run, approval, log } : run;
}

/**
 * 番号の無い仕事が完了・停止で閉じたとき、その仕事への「届いたか分からない」答えに印を付ける（版が進まないので、印で宛先を外す）。
 * 次の仕事の番で送り直すと、前の仕事の答えが新しい指示として渡ってしまうため。送り直しを選ばれたら、質問への答えは止めた指示に残す。
 */
export function endLooseAsks(run: OfficeRun): OfficeRun {
  const hit = (a: OfficeAsk) => a.route === "job" && a.job === undefined && a.state === "unknown" && !a.ended;
  if (!run.asks?.some(hit)) return run;
  return { ...run, asks: run.asks.map((a) => (hit(a) ? { ...a, ended: true as const } : a)) };
}

/** 止めて置く仕事の候補に、ask だけ残る仕事を入れるための判定（jobs.ts から使う）。 */
export function jobHasAsks(run: OfficeRun, job: OfficeJob): boolean {
  return keepsAsks(run, job.id);
}

/** 保存から読む（形の違うものは捨てる）。 */
export function readAsks(value: unknown): OfficeAsk[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const states = new Set(["held", "shown", "answered", "sending", "unknown", "unassigned", "closed"]);
  const str = (v: unknown, n: number) => (typeof v === "string" && v.length <= n ? v : undefined);
  const asks = value.flatMap((v): OfficeAsk[] => {
    const x = v as Record<string, unknown> | null;
    if (!x || typeof x !== "object") return [];
    // 本文・題・答えは、書くときに受け付けた長さのまま読む（長さで捨てると、開き直したときに確認の本文や答えが消える。
    // 前の版の確認の枠も長さを切らずに保存していた）
    const id = str(x.id, 80), staffId = str(x.staffId, 80), text = typeof x.text === "string" ? x.text : undefined;
    if (!id || !staffId || text === undefined || (x.kind !== "question" && x.kind !== "approval") ||
        (x.route !== "job" && x.route !== "triage") || typeof x.state !== "string" || !states.has(x.state) ||
        !Number.isSafeInteger(x.rev) || (x.rev as number) < 0 || !Number.isFinite(x.at)) return [];
    const choices = Array.isArray(x.choices)
      ? x.choices.flatMap((c) => {
        const y = c as Record<string, unknown> | null;
        return y && typeof y.job === "string" && Number.isSafeInteger(y.rev) ? [{ job: y.job, rev: y.rev as number }] : [];
      }).slice(0, 20) : undefined;
    // 渡している途中の記録は、読み直した時点で届いたか分からない
    const state = (x.state === "sending" ? "unknown" : x.state) as OfficeAsk["state"];
    return [{ id, staffId, text, kind: x.kind, route: x.route, rev: x.rev as number, at: x.at as number, state,
      ...(str(x.job, 80) ? { job: x.job as string } : {}),
      ...(str(x.turn, 80) ? { turn: x.turn as string } : {}),
      ...(typeof x.body === "string" ? { body: x.body } : {}),
      ...(typeof x.file === "string" && x.file.length <= 4000 ? { file: x.file } : {}),
      ...(str(x.note, 4000) ? { note: x.note as string } : {}),
      ...(typeof x.answer === "string" && x.answer ? { answer: x.answer } : {}),
      ...(x.auto === true ? { auto: true as const } : {}),
      ...(x.ended === true ? { ended: true as const } : {}),
      ...(Number.isSafeInteger(x.stopped) && (x.stopped as number) > 0 ? { stopped: x.stopped as number } : {}),
      ...(str(x.request, 80) ? { request: x.request as string } : {}),
      ...(str(x.title, 200) ? { title: x.title as string } : {}),
      ...(typeof x.titlePrivate === "boolean" ? { titlePrivate: x.titlePrivate } : {}),
      ...(choices?.length ? { choices } : {}),
      ...(x.agent && typeof x.agent === "object" ? { agent: x.agent as OfficeAsk["agent"] } : {}),
    }];
  });
  // 渡さずに残す記録（unassigned・closed）だけを新しいものから上限まで残す。答えを待つ・渡す途中・届いたか分からない（unknown。
  // 渡す途中で閉じて読み直したものを含む）ものは切らない（記録と合わせた件数で切ると、出している質問や答えが読み直しで消える）
  const records = asks.filter(trimmable);
  const dropped = new Set(records.slice(0, Math.max(0, records.length - MAX_ASK_RECORDS)).map((a) => a.id));
  const kept = asks.filter((a) => !dropped.has(a.id));
  return kept.length ? kept : undefined;
}
