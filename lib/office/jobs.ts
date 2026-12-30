/**
 * 返事待ちの間に受けた別の仕事（2026-12-21）。
 *
 * 取りまとめ役（主担当）はほかの AI の報告を待つ間、番を終えて手が空いている。その間に届いた指示を
 * 預かりに回さず取りまとめ役へ渡し、新しい仕事か・どの仕事への指示かを判断してもらうための記録。
 *
 * - 待っている担当は今までどおり run.awaiting（動いている仕事の合計）に載せる。ほかの画面や検査が見る
 *   「まだ誰かを待っているか」を変えないため。
 * - いまの取りまとめ役の番が受け持つ仕事（run.jobId）以外は run.jobs に「止めて置いた仕事」として
 *   担当の番号と題だけを持つ。報告は run.reports のまま、仕事の番号（job）を付けて分ける。
 * - 取りまとめ役の1回の番（LeadTurn）は、送ったときの仕事・版・事実の版・渡した報告の番号を持つ。
 *   返事の合図は、終わったときに同じ仕事・同じ版のときだけ実行する（文面から仕事を推し量らない）。
 * - 取り消し・停止は、担当が止まったと確かめる（run.stopping から外れる）までは「確認中」のまま残す。
 *   止めた仕事が受け取っていた報告は捨てず、続きを頼まれたら渡す。
 * - 依頼の本文・返事の本文はここに写さない（題と番号だけ）。報告の中身は run.reports が持つ。
 */
import { endLooseAsks, keepsAsks } from "./asks";
import type { DeferredAsk, LeadTurn, OfficeJob, OfficeReport, OfficeRun } from "./types";

/** 同時に動かしておける仕事の数（いまの仕事を含む）。技術上の保護のための値で、登録できる PC の数とは関係ない。超えた指示は今までどおり預かる。 */
export const MAX_OPEN_JOBS = 3;
/** 止めた仕事を、続きを頼めるように残しておく数（新しいものから）。 */
export const MAX_STOPPED_JOBS = 3;

/** 動いている（止めても取り消してもいない）仕事か。 */
export function isActive(job: OfficeJob): boolean {
  return !job.state;
}

/** 止めて置いた（動いている）仕事で待っている担当。 */
export function parkedStaff(run: OfficeRun): Set<string> {
  return new Set((run.jobs ?? []).filter(isActive).flatMap((job) => job.staff));
}

/** 新しい依頼を渡せない担当（別の仕事で待っている・停止をまだ確かめていない）。 */
export function busyStaff(run: OfficeRun): Set<string> {
  const busy = parkedStaff(run);
  for (const id of run.stopping ?? []) busy.add(id);
  return busy;
}

/** いまの仕事で待っている担当（止めて置いた仕事の担当を除く）。 */
/**
 * まだ作業している担当（報告を預かっている間に報告を返し終えた担当は数えない）。
 * 定期実行を受け付けるか（canSeparate）と、定期実行を新しい仕事として始めるか（engine）で同じ判定を使う。
 */
export function pendingStaff(run: OfficeRun): string[] {
  return run.awaiting.filter((id) => !(run.holdDelivery && run.reports.some((r) => r.staffId === id && !r.uncertain)));
}

export function currentAwaiting(run: OfficeRun): string[] {
  if (!run.jobs?.length) return run.awaiting;
  const parked = parkedStaff(run);
  return run.awaiting.filter((id) => !parked.has(id));
}

/** いまの仕事の報告（仕事の番号が付いていないもの）。 */
export function currentReports(run: OfficeRun): OfficeReport[] {
  return run.jobs?.length ? run.reports.filter((r) => !r.job) : run.reports;
}

/** いまの仕事に、待っている担当か預かっている報告があるか。 */
export function currentHasWork(run: OfficeRun): boolean {
  return currentAwaiting(run).length > 0 || currentReports(run).length > 0;
}

/** その担当がいる、止めて置いた（動いている）仕事。 */
export function jobOf(run: OfficeRun, staffId: string): OfficeJob | undefined {
  return run.jobs?.find((job) => isActive(job) && job.staff.includes(staffId));
}

/** 動いている仕事の数（いまの仕事に待ち・報告があれば1件と数える）。止めた・取り消した仕事は数えない。 */
export function openJobCount(run: OfficeRun): number {
  return (run.jobs?.filter(isActive).length ?? 0) + (currentHasWork(run) || keepsAsks(run, run.jobId) ? 1 : 0);
}

/** 止めて置いた仕事の報告が全員分そろったか。 */
export function jobReady(run: OfficeRun, job: OfficeJob): boolean {
  // 受け取り不明で戻した前の報告は、同じ担当への新しい依頼の報告として数えない。
  // 待つ担当がいない（受け取り不明の報告だけが残った）仕事は、報告があればそろった扱い
  // 利用者が話しかけるまで預かっている仕事（held）は、そろっていても渡さない
  return isActive(job) && !job.held && (job.staff.length > 0 || run.reports.some((r) => r.job === job.id)) &&
    job.staff.every((id) => run.reports.some((r) => r.job === job.id && r.staffId === id && !r.uncertain));
}

/** 停止を確かめている最中か（止めるときに作業中だった担当が、まだ止まったと確かめられていない）。 */
export function stopPending(run: OfficeRun, job: OfficeJob): boolean {
  return !!job.halted?.some((id) => run.stopping?.includes(id));
}

/** いまの仕事に番号を付ける（番号が無い古い仕事は、ここで付ける）。 */
export function ensureJobId(run: OfficeRun, at: number, newId: () => string): OfficeRun {
  if (run.jobId) return run;
  const id = newId();
  const jobAt = run.jobAt ?? run.usage.startedAt ?? at;
  // 待っている担当・報告のある担当に加えて、いま取りまとめ役に渡している番の報告（渡し終えた・失敗した依頼）の担当に番号を付ける
  // （会話の使用量の開始時刻からは推定しない。停止をまたいで別の仕事の依頼に番号を付けてしまう）
  const delivered = [...(run.leadTurn?.delivered ?? []), ...(run.turnPlan?.delivered ?? [])].filter((r) => !r.job).map((r) => r.staffId);
  return stampHeld(stampRows({ ...tagAsks(run, id), jobId: id, jobAt }, id,
    [...currentAwaiting(run), ...currentReports(run).map((r) => r.staffId), ...delivered]), id);
}

/**
 * 番号の無いいまの仕事に番号を付けたとき、その仕事の確認・質問（同じ版のもの）にも同じ番号を付ける
 * （付けないと、番号の無い仕事の確認・質問として、宛先が無くなった扱いになる）。
 */
function tagAsks(run: OfficeRun, id: string): OfficeRun {
  const rev = run.jobRev ?? 0;
  // 閉じた番号の無い仕事の答え（ended）は、新しく番号を付けた仕事のものにしない
  const mine = (a: NonNullable<OfficeRun["asks"]>[number]) => a.route === "job" && a.job === undefined && a.rev === rev && !a.ended;
  if (!run.asks?.some(mine)) return run;
  return { ...run, asks: run.asks.map((a) => (mine(a) ? { ...a, job: id } : a)) };
}

/**
 * 番号の無い仕事に番号を付けたとき、その仕事の担当の最後の依頼の記録にも同じ番号を付ける
 * （途中で返事待ちの間の受け付けをオンにした会話。続きから頼むときの戻り先を、担当の名前で当てずに済む）。
 */
function stampRows(run: OfficeRun, id: string, staff: Iterable<string>): OfficeRun {
  let threads = run.threads;
  for (const s of new Set(staff)) {
    const lines = threads?.[s];
    const row = lines?.findLast((l) => l.role === "in" || l.role === "direct");
    if (!lines || row?.role !== "in" || !row.delegation || row.delegation.job !== undefined) continue;
    const delegation = { ...row.delegation, job: id };
    threads = { ...threads, [s]: lines.map((l) => (l !== row ? l : { ...row, delegation })) };
  }
  return threads === run.threads ? run : { ...run, threads };
}

/** 指定した依頼の記録（担当と依頼の番号の組）に、仕事の番号を付ける（番号の付いていない記録だけ）。 */
export function stampTasks(run: OfficeRun, id: string, tasks: readonly { staff: string; task?: string }[]): OfficeRun {
  let threads = run.threads;
  for (const { staff, task } of tasks) {
    const lines = threads?.[staff];
    if (!task || !lines?.some((l) => l.id === task && l.role === "in" && l.delegation && l.delegation.job === undefined)) continue;
    threads = { ...threads, [staff]: lines.map((l) => (l.id === task && l.role === "in" && l.delegation && l.delegation.job === undefined
      ? { ...l, delegation: { ...l.delegation, job: id } } : l)) };
  }
  return threads === run.threads ? run : { ...run, threads };
}

/**
 * 番号の無い仕事に番号を付けたとき、番の失敗で止めた依頼の記録（頼み直さない記録）にも同じ番号を付ける
 * （止めた担当は待ちから外れているので、担当から辿る番号付けでは漏れる。続きから頼むときの戻り先にする）。
 */
function stampHeld(run: OfficeRun, id: string): OfficeRun {
  const held = run.heldDispatch?.filter((h) => h.job === undefined);
  if (!held?.length) return run;
  run = stampTasks(run, id, held);
  return { ...run, heldDispatch: run.heldDispatch!.map((h) => (h.job === undefined ? { ...h, job: id } : h)) };
}

/** いまの仕事（待ち・報告）を止めて置く。番号が無い古い仕事には、ここで番号を付ける。 */
export function parkCurrent(run: OfficeRun, at: number, newId: () => string, except?: ReadonlySet<string>): OfficeRun {
  // except：この番のうちに新しく頼んだ担当（振り分けの前に道具で頼んだ分）。止めて置く仕事には入れない
  const staff = currentAwaiting(run).filter((id) => !except?.has(id));
  // 受け取り不明で戻した前の報告は、番より前からある報告なので、新しく頼んだ担当のものでも止めて置く仕事に残す
  const reports = currentReports(run).filter((r) => r.uncertain || !except?.has(r.staffId));
  // 確認・質問だけが残っている仕事（担当も報告も無い）も止めて置く（答えをその仕事へ渡せるように）
  if (!staff.length && !reports.length && !keepsAsks(run, run.jobId)) return run;
  const id = run.jobId ?? newId();
  if (!run.jobId) run = stampHeld(tagAsks(run, id), id);
  const job: OfficeJob = { id, staff: [...staff], at: run.jobAt ?? run.usage.startedAt ?? at,
    ...(run.usage.title ? { title: run.usage.title } : {}),
    ...(run.usage.titlePrivate !== undefined ? { titlePrivate: run.usage.titlePrivate } : {}),
    ...(run.usage.titleDirect ? { titleDirect: true as const } : {}),
    ...(run.jobRev ? { rev: run.jobRev } : {}) };
  // 報告だけ残っている担当（質問付きなど）も、この仕事の担当として数える。
  // 受け取り不明で戻した前の報告だけの担当は入れない（もう作業していないので、新しい報告を待ち続けてしまう）
  for (const r of reports) if (!r.uncertain && !job.staff.includes(r.staffId)) job.staff.push(r.staffId);
  return stampRows({
    ...run,
    jobs: [...(run.jobs ?? []), job],
    reports: run.reports.map((r) => (reports.includes(r) ? { ...r, job: id } : r)),
    // 受け取り不明の報告だけの担当の依頼の行にも番号を付ける（待つ担当には入れないが、続きから頼むときの戻り先はこの仕事）
  }, id, [...job.staff, ...reports.map((r) => r.staffId)]);
}

/**
 * 止めて置いた仕事を、取りまとめ役のいまの仕事に戻す（報告から仕事の番号を外し、題を戻す）。
 * resume＝止めた仕事の続きを頼まれた・対象を付け替えた。版を進める（前の版に向けた返事を実行しない）。
 */
export function unpark(run: OfficeRun, job: OfficeJob, resume = false): OfficeRun {
  const jobs = (run.jobs ?? []).filter((j) => j.id !== job.id);
  const usage = { ...run.usage, title: job.title, titlePrivate: job.titlePrivate, titleDirect: job.titleDirect };
  if (usage.title === undefined) delete usage.title;
  if (usage.titlePrivate === undefined) delete usage.titlePrivate;
  if (usage.titleDirect === undefined) delete usage.titleDirect;
  const rev = (job.rev ?? 0) + (resume ? 1 : 0);
  const next: OfficeRun = {
    ...run,
    jobs: jobs.length ? jobs : undefined,
    jobId: job.id,
    jobAt: job.at,
    usage,
    reports: run.reports.map((r) => (r.job === job.id ? withoutJob(r) : r)),
  };
  if (rev) next.jobRev = rev;
  else delete next.jobRev;
  return next;
}

function withoutJob(r: OfficeReport): OfficeReport {
  const { job: _job, ...rest } = r;
  return rest;
}

/**
 * いまの仕事の番号・版を外す（止めた・取り消したあと）。版は進めて、送った番の返事を古い扱いにする。
 * withTitle＝いまの仕事を記録に移したので、題も外す（次の指示の題が、移した仕事の題にならないように）。
 */
function dropCurrent(run: OfficeRun, withTitle: boolean): OfficeRun {
  const next = { ...run, jobRev: (run.jobRev ?? 0) + 1 };
  delete next.jobId;
  delete next.jobAt;
  if (withTitle && (next.usage.title !== undefined || next.usage.titlePrivate !== undefined || next.usage.titleDirect !== undefined)) {
    const usage = { ...next.usage };
    delete usage.title;
    delete usage.titlePrivate;
    delete usage.titleDirect;
    next.usage = usage;
  }
  return next;
}

/**
 * その仕事だけを取り消す。ほかの仕事は止めない。担当の停止は呼び出し側が頼み、run.stopping に載せる。
 * 取り消した仕事の報告は取りまとめ役へ渡さない（担当の会話には残る）。担当が止まったと確かめたら記録を消す。
 */
export function cancelJob(run: OfficeRun, id: string, at: number, newId: () => string): { run: OfficeRun; halted: string[] } {
  if (id === run.jobId) {
    run = parkCurrent(run, at, newId);
    // 待ちも報告も無い、いまの仕事（取りまとめ役が書いている途中など）
    if (!run.jobs?.some((j) => j.id === id)) {
      const job: OfficeJob = { id, staff: [], at: run.jobAt ?? at, ...(run.usage.title ? { title: run.usage.title } : {}),
        ...(run.usage.titlePrivate !== undefined ? { titlePrivate: run.usage.titlePrivate } : {}),
        ...(run.usage.titleDirect ? { titleDirect: true as const } : {}) };
      run = { ...run, jobs: [...(run.jobs ?? []), job] };
    }
    run = dropCurrent(run, true);
  }
  const job = run.jobs?.find((j) => j.id === id);
  if (!job || job.state === "cancelled") return { run, halted: [] };
  // 受け取り不明の前の報告があっても、同じ担当が新しい依頼で作業中なら止める
  const halted = isActive(job) ? job.staff.filter((s) => run.awaiting.includes(s) && !run.reports.some((r) => r.job === id && r.staffId === s && !r.uncertain)) : [];
  const jobs = (run.jobs ?? []).map((j) => j.id === id
    ? { ...j, staff: [], state: "cancelled" as const, rev: (j.rev ?? 0) + 1, ...(halted.length ? { halted } : {}) } : j);
  return { run: { ...run, jobs, awaiting: run.awaiting.filter((s) => !job.staff.includes(s)) }, halted };
}

/**
 * 全体を止めた・取りまとめ役が失敗した・開き直した：動いている仕事を「止めた仕事」として残す。
 * 受け取っていた報告は捨てない（続きを頼まれたら渡す）。担当が止まったかは run.stopping で確かめる。
 * uncertain＝止まったかを確かめる手段が無い（開き直し）。
 */
export function haltJobs(run: OfficeRun, at: number, newId: () => string, uncertain = false, leadJob = false): OfficeRun {
  const before = run;
  run = parkCurrent(run, at, newId);
  let moved = run !== before;
  // 取りまとめ役だけで進めていた仕事（担当の待ちも報告も無い）も、開き直しのときは「止まったか分からない」として残す
  if (!moved && leadJob && uncertain && run.jobId) {
    const job: OfficeJob = { id: run.jobId, staff: [], at: run.jobAt ?? run.usage.startedAt ?? at, uncertain: true,
      ...(run.usage.title ? { title: run.usage.title } : {}),
      ...(run.usage.titlePrivate !== undefined ? { titlePrivate: run.usage.titlePrivate } : {}),
      ...(run.usage.titleDirect ? { titleDirect: true as const } : {}),
      ...(run.jobRev ? { rev: run.jobRev } : {}) };
    run = { ...run, jobs: [...(run.jobs ?? []), job] };
    moved = true;
  }
  const jobs = (run.jobs ?? []).map((job): OfficeJob => {
    // 停止の確かめを待っていた仕事は、開き直すと確かめられない（取り消した仕事も「取り消した」とは見せない）
    if (job.state === "cancelled" || job.state === "stopped") return uncertain && stopPending(run, job) ? { ...job, uncertain: true } : job;
    const halted = job.staff.filter((s) => !run.reports.some((r) => r.job === job.id && r.staffId === s && !r.uncertain));
    // 止めた仕事は預かりの対象ではない（会話の預かりと一緒に、仕事ごとの預かりの印も外す。報告は残す）
    const { held: _held, ...rest } = job;
    void _held;
    // 開き直し：本人の答えだけを待っていた仕事には、止まった担当も失う報告も無い。答えたらその仕事の続きになるよう、開いたまま置く
    if (uncertain && !job.staff.length && !run.reports.some((r) => r.job === job.id) &&
        run.asks?.some((a) => (a.state === "shown" || a.state === "held") && a.route === "job" && a.job === job.id)) return rest;
    return { ...rest, staff: [], state: "stopped", rev: (job.rev ?? 0) + 1,
      ...(halted.length ? { halted } : {}), ...(uncertain && halted.length ? { uncertain: true as const } : {}) };
  });
  const next = dropCurrent({ ...run, jobs: jobs.length ? jobs : undefined, awaiting: [] }, moved);
  delete next.busyNote;
  delete next.pendingTriage;
  delete next.holdDelivery;
  return pruneJobs(next);
}

/**
 * 停止を頼んだが、止まったと確かめられなかった。確認待ちから外し（その担当を永久にふさがない）、
 * その担当を止めようとした仕事は「止まったか分からない」として残す（止めた扱いにはしない）。
 */
export function stopUnconfirmed(run: OfficeRun, staffId: string): OfficeRun {
  if (!run.stopping?.includes(staffId)) return run;
  const stopping = run.stopping.filter((id) => id !== staffId);
  const jobs = run.jobs?.map((job): OfficeJob => (job.halted?.includes(staffId) ? { ...job, uncertain: true } : job));
  return pruneJobs({ ...run, stopping: stopping.length ? stopping : undefined, ...(jobs ? { jobs } : {}) });
}

/** 前の版の後送りの記録の件数の上限（読み込み時に run.asks へ移すときだけ使う） */
const MAX_DEFERRED_ASKS = 10;

/** 前の版の保存から読んだ後送りの確認・質問（形が違うものは捨てる。text が空＝内容を写さなかったもの）。読み込み時に run.asks へ移す。 */
export function readDeferredAsks(value: unknown): DeferredAsk[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const asks = value.flatMap((v): DeferredAsk[] => {
    if (!v || typeof v !== "object") return [];
    const a = v as Record<string, unknown>;
    if ((a.kind !== "question" && a.kind !== "approval") || typeof a.text !== "string" ||
      typeof a.at !== "number" || !Number.isFinite(a.at) || !Array.isArray(a.staff)) return [];
    const staff = a.staff.filter((x): x is string => typeof x === "string" && !!x && x.length <= 80).slice(0, 20);
    if (!staff.length) return [];
    const job = typeof a.job === "string" && a.job && a.job.length <= 80 ? a.job : undefined;
    return [{ ...(job ? { job } : {}), staff, kind: a.kind, text: Array.from(a.text).slice(0, 1200).join(""), at: a.at }];
  }).slice(-MAX_DEFERRED_ASKS);
  return asks.length ? asks : undefined;
}

/** 消えた仕事の「頼み直さない依頼」の記録を外す（いまの仕事と残っている仕事の分だけ残す）。 */
export function dropHeld(run: OfficeRun): OfficeRun {
  if (!run.heldDispatch) return run;
  const live = new Set([run.jobId, ...(run.jobs ?? []).map((j) => j.id)]);
  const held = run.heldDispatch.filter((h) => live.has(h.job));
  if (held.length === run.heldDispatch.length) return run;
  const next = { ...run };
  if (held.length) next.heldDispatch = held; else delete next.heldDispatch;
  return next;
}

/** 担当が止まったと確かめられた。 */
export function confirmStopped(run: OfficeRun, staffId: string): OfficeRun {
  const pending = !!run.stopping?.includes(staffId);
  if (!pending && !run.jobs?.some((job) => job.halted?.includes(staffId))) return run;
  const stopping = (run.stopping ?? []).filter((id) => id !== staffId);
  // 止まったと確かめた担当は、どの仕事の「止めようとした担当」からも外す（あとで別の停止が失敗しても、この仕事を巻き込まない）。
  // 確かめが遅れて届き（開き直しなどで確認待ちが消えていた）、止めようとした担当が全員止まったと分かった仕事は「分からない」を外す
  const jobs = run.jobs?.map((job): OfficeJob => {
    if (!job.halted?.includes(staffId)) return job;
    const next: OfficeJob = { ...job };
    const halted = job.halted.filter((id) => id !== staffId);
    if (halted.length) next.halted = halted;
    else {
      delete next.halted;
      delete next.uncertain;
    }
    return next;
  });
  return pruneJobs({ ...run, stopping: stopping.length ? stopping : undefined, ...(jobs ? { jobs } : {}) });
}

/**
 * 片づけ：取り消して担当の停止を確かめた仕事・報告の無い止めた仕事は消す。止めた仕事は新しいものから
 * MAX_STOPPED_JOBS 件まで残す。消した仕事の報告も消す（担当の会話には残っている）。
 */
export function pruneJobs(run: OfficeRun): OfficeRun {
  if (!run.jobs) return run;
  const hasReports = (job: OfficeJob) => run.reports.some((r) => r.job === job.id);
  // 止まったか分からない仕事は、取り消した仕事でも残す（「止めた」と見せないため）
  let jobs = run.jobs.filter((job) => isActive(job) || stopPending(run, job) || job.uncertain ||
    (job.state === "stopped" && hasReports(job)));
  const stopped = jobs.filter((job) => !isActive(job) && !stopPending(run, job)).sort((a, b) => b.at - a.at);
  const drop = new Set(stopped.slice(MAX_STOPPED_JOBS).map((job) => job.id));
  jobs = jobs.filter((job) => !drop.has(job.id));
  const kept = new Set(jobs.map((job) => job.id));
  const reports = run.reports.filter((r) => !r.job || kept.has(r.job));
  if (jobs.length === run.jobs.length && reports.length === run.reports.length) return run;
  return dropHeld({ ...run, jobs: jobs.length ? jobs : undefined, reports });
}

/** 開いている仕事を全部閉じる（返事待ちの間の受け付けを使っていない会話。今までの停止と同じ）。 */
export function closeJobs(run: OfficeRun): OfficeRun {
  if (!run.jobs && run.jobId === undefined && run.jobAt === undefined && run.busyNote === undefined && !run.pendingTriage) return run;
  const next = { ...run };
  delete next.jobs;
  delete next.jobId;
  delete next.jobAt;
  delete next.busyNote;
  delete next.pendingTriage;
  if (run.jobId !== undefined || run.jobRev !== undefined) next.jobRev = (run.jobRev ?? 0) + 1;
  else return endLooseAsks(next);
  return next;
}

/** どの仕事への指示かを選んでもらう候補。いまの仕事は、待ち・報告があるか、返事待ちの間に預かった指示のときだけ入れる。 */
export function jobChoices(run: OfficeRun, withCurrent: boolean): string[] {
  // 担当も報告も無い仕事（開き直したときに取りまとめ役だけで進めていた仕事）は候補にしない。
  // 続けられるものが無く、候補に入れると次の発言のたびに「どの仕事か」を聞き返し、元の指示の題も送ってしまう
  // 確認・質問だけが残っている仕事も候補にする（その仕事への指示を、別の仕事に入れない）
  const others = (run.jobs ?? []).filter((job) => job.state !== "cancelled" && !stopPending(run, job) &&
    (job.staff.length > 0 || !!job.halted?.length || run.reports.some((r) => r.job === job.id) || keepsAsks(run, job.id))).map((job) => job.id);
  return [...(withCurrent && run.jobId ? [run.jobId] : []), ...others];
}

/** 取りまとめ役の返事が、送った番と同じ仕事・同じ版に向いているか。 */
export function turnMatches(run: OfficeRun, turn: LeadTurn): boolean {
  return turn.job === run.jobId && turn.rev === (run.jobRev ?? 0);
}

/** 名簿から消えた担当を、止めて置いた仕事からも外す。待つ相手も報告も無くなった仕事は閉じる。 */
export function syncJobs(run: OfficeRun, ids: Set<string>): OfficeRun {
  if (!run.jobs) return run;
  const jobs = run.jobs
    .map((job) => ({ ...job, staff: job.staff.filter((id) => ids.has(id)), ...(job.halted ? { halted: job.halted.filter((id) => ids.has(id)) } : {}) }))
    .filter((job) => !isActive(job) || job.staff.length > 0 || run.reports.some((r) => r.job === job.id) || keepsAsks(run, job.id));
  return pruneJobs({ ...run, jobs: jobs.length ? jobs : undefined });
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** 保存から読んだ仕事の記録を確かめる。形が違えば捨てる（待ちの担当は run.awaiting が持つ）。 */
export function repairJobs(value: unknown): OfficeJob[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const jobs: OfficeJob[] = [];
  for (const raw of value.slice(0, (MAX_OPEN_JOBS + MAX_STOPPED_JOBS) * 2)) {
    if (!raw || typeof raw !== "object") continue;
    const j = raw as Record<string, unknown>;
    if (typeof j.id !== "string" || !j.id || j.id.length > 80 || !strings(j.staff) ||
        typeof j.at !== "number" || !Number.isFinite(j.at)) continue;
    jobs.push({ id: j.id, staff: j.staff, at: j.at,
      ...(typeof j.title === "string" ? { title: j.title.slice(0, 200) } : {}),
      ...(typeof j.titlePrivate === "boolean" ? { titlePrivate: j.titlePrivate } : {}),
      ...(count(j.rev) ? { rev: j.rev } : {}),
      ...(j.state === "stopped" || j.state === "cancelled" ? { state: j.state } : {}),
      ...(strings(j.halted) ? { halted: j.halted } : {}),
      ...(j.uncertain === true ? { uncertain: true as const } : {}),
      ...(j.held === true ? { held: true as const } : {}),
      ...(j.titleDirect === true ? { titleDirect: true as const } : {}) });
  }
  return jobs.length ? jobs : undefined;
}

/** 保存から読んだ取りまとめ役の番を確かめる。 */
export function repairLeadTurn(value: unknown): LeadTurn | undefined {
  if (!value || typeof value !== "object") return undefined;
  const t = value as Record<string, unknown>;
  if (typeof t.id !== "string" || !count(t.rev) || !count(t.ctx) || !strings(t.results) ||
      typeof t.at !== "number" || !Number.isFinite(t.at) || (t.job !== undefined && typeof t.job !== "string")) return undefined;
  return { id: t.id, rev: t.rev, ctx: t.ctx, results: t.results, at: t.at,
    ...(typeof t.job === "string" ? { job: t.job } : {}),
    ...(strings(t.staff) ? { staff: t.staff.slice(0, 50) } : {}),
    ...(typeof t.request === "string" ? { request: t.request } : {}),
    ...(strings(t.choices) ? { choices: t.choices.slice(0, MAX_OPEN_JOBS + MAX_STOPPED_JOBS) } : {}),
    ...(typeof t.title === "string" ? { title: t.title.slice(0, 200) } : {}),
    ...(typeof t.titlePrivate === "boolean" ? { titlePrivate: t.titlePrivate } : {}),
    ...(typeof t.jobNote === "string" && t.jobNote ? { jobNote: t.jobNote.slice(0, 4000) } : {}),
    ...(Array.isArray(t.delivered) ? { delivered: t.delivered.filter(isReport).slice(0, 50) } : {}),
    ...(readDeferredAsks(t.asks) ? { asks: readDeferredAsks(t.asks)! } : {}),
    ...(strings(t.answers) ? { answers: t.answers.slice(0, 20) } : {}) };
}

function isReport(v: unknown): v is OfficeReport {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return typeof r.staffId === "string" && typeof r.text === "string" && strings(r.files) && typeof r.failed === "boolean" &&
    (r.id === undefined || typeof r.id === "string") && (r.job === undefined || typeof r.job === "string") &&
    (r.questionTo === undefined || typeof r.questionTo === "string") && (r.directAttachment === undefined || typeof r.directAttachment === "boolean") &&
    (r.directTo === undefined || typeof r.directTo === "string") && (r.uncertain === undefined || r.uncertain === true) &&
    (r.received === undefined || r.received === true);
}
