import { explanation, failureDetail, workDetails, type WorkDetails } from "./work-details";
import { canAnswerProvider, providerQuestions } from "./provider-question";
import { lastContext, switchProvider } from "./provider-memory";
import { currentTasks, hasProviderWork, needsProviderResult } from "./provider-tasks";
import { agentFailure, failureKind, restartsAfterRefusal, type FailureKind } from "./agent-failure";
import { noticeUntil } from "./limit-wait";
import { unaskedText } from "./unasked";
import { beginDelegation, blockedAssignment, canResumeTask, canStopTask, endDelegation, interruptDelegations, isTaskRole, lastDelegation, markCancelledJob, mayRelay, resumeHome, taskDirection, taskFor, taskNeedsApproval, type TaskLimits } from "./delegated-task";
import { agentAddress, agentName, agentSessionKey, agentStamp, knownAgent, rosterKey, sameSession } from "./agents";
/**
 * AIオフィスの進行役。出来事（利用者の指示・AI の実況）を受けて、会社の「いま」を次に進める。
 *
 * 画面にも Tauri にも触らない。`step(run, office, input, locale)` が新しい状態と
 * 「外でやってほしいこと（effects）」を返すだけなので、録った実況を流して試験できる。
 */
import { commandInput } from "./composer-command";
import { canQuote, canReviewArguments, containsManual, manualChanged, markPrivateQuotes, shareable } from "./shareable";
import { tellable } from "./report-secrets";
import { argumentsPrivate, autoLogText } from "./secret-mask";
import { mayContinue } from "./continue-after-close";
import { mayResumeRequest, queueLimit as MAX_PENDING, requestTarget, resumableText } from "./paused-requests";
import { reselectFiles } from "./waiting-files";
import { recordRoutineStep, recoverResults } from "./routine-history";
import { needsFileCheck } from "./projects";
import { mayOrganize, placement } from "./organize";
import { goalChecks, goalProgress, goalPrompt, goalSignal, goalTeam, startGoal } from "./local-goal";
import { reachedBudget, totalTokens, validBudget } from "./token-budget";
import { contextSample, lastMessageInput } from "./context-sample";
import type { Retention } from "./usage-policy";
import { appendUsage, readLimits, resultTokens, usageDetail } from "./usage";
import { claudeCounts } from "./claude-counts";
import { translateMessage, type Locale } from "../i18n";
import { officeT, type OfficeKey } from "./i18n";
import { describeOfficeTool } from "./tool-text";
import { asksToLeave, leaveText, markText } from "../agent-marks";
import { askDetail } from "./ask-text";
import { collectArtifacts } from "../turn-artifacts";
import { cleanJobName } from "./job-name";
import { withoutPapers } from "./paper-names";
import { busyStaff, cancelJob, closeJobs, confirmStopped, dropHeld, stopUnconfirmed, currentAwaiting, currentHasWork, currentReports, ensureJobId, haltJobs, isActive, jobChoices, jobOf, jobReady, MAX_OPEN_JOBS, openJobCount, parkCurrent, parkedStaff, pendingStaff, pruneJobs, stampTasks, stopPending, syncJobs, turnMatches, unpark } from "./jobs";
import { anyWaiting, answersFor, askLive, endLooseAsks, jobWaits, keepsAsks, markStopped, numbered, removeAsks, shownAsk, triageChoices, trimAskRecords, updateAsk, viewAsks } from "./asks";
import { trimMoved } from "./older-rows";
import { addInquiry, attachReplies, dropQueued, linkInquiry, noteHelper, noteReport, oneMatter, oneTurn, sameMatter } from "./inquiries";
import type { ToolUseBlock } from "../types";
import {
  delegationMessage,
  findStaffByAddress,
  INQUIRY_HEAD,
  inquiryMessage,
  parseLeadDirectives,
  delegationStateNote,
  unsentDelegationMessage,
  reportsMessage,
  unfinishedPlain,
  unknownStaffMessage,
  parseJobChoice,
  jobsChoiceNote,
  jobReportHeader, deliveryRetryNote, jobWhichNote, jobDroppedNote,
  jobBusyNote,
  dispatchHeldNote,
  jobRoutedMessage,
  jobAskUnsentNote,
  askAnswerNote,
  jobAnswerHeader,
  jobUnassignedAskNote,
  jobQuestionGoneNote,
  jobCancelledNote,
  type JobChoice,
  type JobRowState,
} from "./protocol";
import type {
  AutoLevel,
  LeadTurn,
  Office,
  OfficeEffect,
  OfficeInput,
  OfficeReport,
  OfficeAsk,
  OfficeRun,
  Staff,
  StaffRuntime,
  ThreadLine,
  TurnWork,
} from "./types";

const MAX_NOTICES = 60;
const MAX_DELIVERIES = 100;
/** 自動で通した許可の記録の上限（これより古いものは消える） */
export const MAX_AUTO_LOG = 200;
/** 自動で通した許可の記録1件に残す中身の上限（字） */
export const AUTO_LOG_TEXT_MAX = 2000;
/** 通知の本文に出す長さ（これより長い説明は切って出す） */
const NOTIFY_BODY = 80;
/** 報告の束に添える連絡（AIの報告ではないもの）の印 */
const NOTE = "__note__";
/** 外へ送る前の確認の番号の頭（src-tauri/src/providers/acp_transport.rs の PermissionBroker::LEAVE_ASK と同じ文字） */
const SEND_OUTSIDE = "send-outside";

let seq = 0;
function uid(prefix: string, at: number): string {
  seq = (seq + 1) % 1_000_000;
  return `${prefix}-${at.toString(36)}-${seq.toString(36)}`;
}

/** 返事待ちの間の別の仕事の文言（共通の辞書に置く）。 */
function jobT(key: string, locale: Locale, vars?: Record<string, string | number>): string {
  return translateMessage("common", key, locale, vars);
}

/** 題を外に見せてよい形に（鍵らしい文字を含む題は伏せる）。 */
function jobLabel(title: string | undefined, locale: Locale): string {
  if (!title) return jobT("jobs.untitled", locale);
  return shareable(title) ? clip(title, 40) : jobT("jobs.privateTitle", locale);
}

/**
 * 取りまとめ役に見せる題（表示言語では変えない。鍵らしい文字を含む題は伏せる）。
 * 利用者が担当に直接頼んだ文から付けた題（direct）は出さない（担当が受け取って報告するまで、その文を取りまとめ役へ渡していない。
 * 起動の前の確認で止まった依頼の文も含む）。画面と RUNner の題は別（そのまま出す）。
 */
function aiJobTitle(title: string | undefined, direct?: boolean): string {
  if (direct) return "利用者が担当に直接頼んだ仕事";
  if (!title) return "題のない仕事";
  return shareable(title) ? clip(title, 40) : "（題は伏せています）";
}

/** 題にする文。スマホから付けた資料の名前は、本人の文ではないので入れない。 */
const titleWords = (text: string) => withoutPapers(text).replace(/\s+/g, " ").trim();
/** 題を、スマホの一覧や RUNner へ出さないか。題は改行を詰めて作るので、行を分けて書いた鍵も見つかるように、詰める前の文でも確かめる。 */
const secretTitle = (text: string) => !tellable(titleWords(text)) || !tellable(withoutPapers(text).replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " "));
/** 新しい指示から付ける題（受け付けたときの判定を残す）。 */
function titleOf(text: string): { title?: string; titlePrivate?: boolean } {
  const asked = text.startsWith(BOSS_PREFIX) ? text.slice(BOSS_PREFIX.length) : text, said = titleWords(asked);
  return said ? { title: said.slice(0, TITLE_MAX), titlePrivate: secretTitle(asked) } : {};
}

/**
 * 利用者の発言を渡す番に、どの仕事への指示かを選んでもらう候補を付ける。いまの仕事は、待ち・報告があるか、
 * 返事待ちの間に預かった指示のときだけ候補に入れる（ふだんの会話の続きを新しい仕事にしない）。
 */
function planChoices(run: OfficeRun, text: string, at: number): OfficeRun {
  // 並行受付がオフの会話では、どの仕事かを選ばせない（今までどおり、いまの仕事の続き）。
  // 途中でオフにしても、止めて置いた仕事が動いている間と、オンのときに預かった指示は選ばせる（別の仕事に黙って入れない）
  if (!run.parallel && !run.pendingTriage && !run.jobs?.some(isActive)) return run;
  // 確認・質問だけが残っているいまの仕事も候補に入れる（[[新規]] で別の仕事にしたとき、その確認・質問を新しい仕事へ混ぜない）
  const withCurrent = !!run.pendingTriage || currentHasWork(run) || keepsAsks(run, run.jobId);
  if (run.pendingTriage) { run = { ...run }; delete run.pendingTriage; }
  if (withCurrent) run = ensureJobId(run, at, () => uid("job", at));
  const choices = jobChoices(run, withCurrent);
  return choices.length ? { ...run, turnPlan: { ...run.turnPlan, choices, ...titleOf(text) } } : run;
}

/** 返事待ちの間に届いた指示を、取りまとめ役へすぐ渡す。新しい仕事か・どの仕事への指示かは取りまとめ役が選ぶ。 */
function beginTriage(run: OfficeRun, office: Office, text: string, at: number, locale: Locale): OfficeRun {
  run = planChoices({ ...run, pendingTriage: true }, text, at);
  const lead = leadOf(office);
  if (lead) run = setStaff(run, lead.id, { task: clip(titleOf(text).title ?? "", 28) || null });
  return pushLog(run, { kind: "system", staffId: null, at,
    text: jobT("jobs.accepted", locale, { name: lead ? agentName(office, lead) : "" }) });
}

/**
 * 取りまとめ役が [[新規]] を選んだ：いまの仕事（待ち・報告）を止めて置き、新しい仕事を始める。
 * この番のうちに道具で頼んだ担当（fresh）は、新しい仕事の担当として残す（元の仕事に入れない）。
 */
function startNewJob(run: OfficeRun, who: Staff, turn: LeadTurn, fresh: ReadonlySet<string>, at: number, locale: Locale): OfficeRun {
  const from = run.jobId;
  run = parkCurrent(run, at, () => uid("job", at), fresh);
  const usage = { ...run.usage };
  delete usage.title;
  delete usage.titlePrivate;
  delete usage.titleDirect;
  if (turn.title) { usage.title = turn.title; if (turn.titlePrivate !== undefined) usage.titlePrivate = turn.titlePrivate; }
  run = moveFreshDeliveries({ ...run, jobId: uid("job", at), jobAt: turn.at, usage }, fresh, from, turn.at);
  delete run.jobRev;
  run = setStaff(run, who.id, { task: turn.title ? clip(turn.title, 28) : null });
  return pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.newJob", locale, { title: jobLabel(turn.title, locale) }) });
}

/**
 * この番のうちに新しく頼んだ担当（fresh）の成果物を、振り分けた仕事（いまの run.jobId）へ移す。
 * 振り分けの合図より先に担当がファイルを作ると、成果物だけが元の仕事に残り、別の仕事の完了で開いてしまう。
 */
function moveFreshDeliveries(run: OfficeRun, fresh: ReadonlySet<string>, from: string | undefined, since: number): OfficeRun {
  const to = run.jobId;
  if (!fresh.size || !to || from === to) return run;
  let moved = false;
  const deliveries = run.deliveries.map((x) => {
    if (!fresh.has(x.staffId) || x.at < since || (x.job !== undefined && x.job !== from)) return x;
    moved = true;
    return { ...x, job: to };
  });
  return moved ? { ...run, deliveries } : run;
}

/** この番のうちに新しく頼んだ担当（番を送ったときに待っていなかった、いまの仕事の担当）。 */
function freshStaff(run: OfficeRun, turn: LeadTurn): Set<string> {
  const before = new Set(turn.staff ?? []);
  return new Set(currentAwaiting(run).filter((id) => !before.has(id)));
}

/** 完了した仕事の成果物（ほかの仕事の担当・報告のファイルは入れない）。 */
function finishedFiles(run: OfficeRun) {
  const since = run.jobAt ?? run.usage.startedAt;
  if (since === null || since === undefined) return [];
  const parked = parkedStaff(run);
  // ほかの仕事の報告に載ったファイルは、同じ担当が出したものだけ外す（別の担当が同じ場所に書いた成果物は残す）
  const others = new Set(run.reports.filter((r) => r.job && r.job !== run.jobId).flatMap((r) => r.files.map((f) => `${r.staffId}\n${f}`)));
  // 作った仕事が分かる成果物は、その仕事で選ぶ（同じ担当が別の仕事で同じファイルを書き直しても消さない）
  return run.deliveries.filter((x) => x.at >= since && (x.job ? x.job === run.jobId
    : !parked.has(x.staffId) && !others.has(`${x.staffId}\n${x.artifact.target}`))).map((x) => x.artifact);
}

/** 確認・質問の作った時点の宛先（仕事・版・番）。 */
function askBase(run: OfficeRun, turn: LeadTurn | undefined): Pick<OfficeAsk, "job" | "rev" | "turn"> {
  return { ...(run.jobId ? { job: run.jobId } : {}), rev: run.jobRev ?? 0, ...(turn ? { turn: turn.id } : {}) };
}

/** 確認・質問を1件、正本に積む（提示は presentAsks が1件ずつ行う）。 */
function addAsk(run: OfficeRun, office: Office, who: Staff, ask: Omit<OfficeAsk, "id" | "staffId" | "at" | "state" | "rev"> & Partial<Pick<OfficeAsk, "state" | "rev">>, at: number): OfficeRun {
  const full: OfficeAsk = { state: "held", rev: 0, ...ask, id: uid(ask.kind === "approval" ? "a" : "m", at), staffId: who.id, agent: agentStamp(office, who), at };
  return trimAskRecords({ ...run, asks: [...(run.asks ?? []), full] });
}

/** どの仕事かを確かめる質問を出したときの候補（並びと版を残す。答えはこの候補で振り分けの番へ渡す）。 */
function choicesOf(run: OfficeRun, turn: LeadTurn): { job: string; rev: number }[] {
  return (turn.choices ?? []).map((job) => ({ job, rev: job === run.jobId ? run.jobRev ?? 0 : run.jobs?.find((j) => j.id === job)?.rev ?? 0 }));
}

/** 宛先を決められない確認・質問：答え・OK を受け付けずに記録として残し、取りまとめ役には次の番の頭で1回伝える。 */
function unassignedAsk(run: OfficeRun, office: Office, who: Staff, kind: OfficeAsk["kind"], text: string, at: number, locale: Locale, extra: Partial<OfficeAsk> = {}): OfficeRun {
  run = addAsk(run, office, who, { route: "job", kind, text, ...extra, state: "unassigned", rev: run.jobRev ?? 0 }, at);
  run = pushLog(run, { kind: "system", staffId: null, at, text: canQuote(office, text)
    ? jobT("jobs.askUnassigned", locale, { name: agentName(office, who), text: clip(text, 300) })
    : jobT("jobs.askUnassignedPrivate", locale, { name: agentName(office, who) }) });
  const note = jobUnassignedAskNote();
  return run.jobNote?.includes(note) ? run : { ...run, jobNote: [run.jobNote, note].filter(Boolean).join("\n") };
}

/**
 * 取りまとめ役の返事に書かれた確認・質問を、正本に積む（書かれた順。確認を先に）。
 * bound＝この番の仕事に結び付ける／triage＝どの仕事か決まらない番の質問（答えは同じ候補で振り分けの番へ。確認は受け付けない）／
 * unassigned＝宛先を決められない。返り値の open は、利用者の答えを待つ件数（unassigned は数えない）。
 */
function recordAsks(run: OfficeRun, office: Office, who: Staff, d: Pick<ReturnType<typeof parseLeadDirectives>, "approvals" | "questions">,
    mode: "bound" | "triage" | "unassigned", turn: LeadTurn | undefined, at: number, locale: Locale, note?: string): { run: OfficeRun; open: number } {
  let open = 0;
  const base = askBase(run, turn);
  const noteOnce = () => (note && !open ? { note } : {});
  for (const ap of d.approvals) {
    if (mode !== "bound") { run = unassignedAsk(run, office, who, "approval", ap.title, at, locale, { body: ap.body, file: ap.file }); continue; }
    run = addAsk(run, office, who, { route: "job", kind: "approval", text: ap.title, body: ap.body, file: ap.file, ...base, ...noteOnce() }, at);
    open++;
  }
  for (const q of d.questions) {
    if (mode === "bound") run = addAsk(run, office, who, { route: "job", kind: "question", text: q, ...base, ...noteOnce() }, at);
    else if (mode === "triage" && turn?.choices?.length) {
      run = addAsk(run, office, who, { route: "triage", kind: "question", text: q, rev: 0, turn: turn.id, choices: choicesOf(run, turn), ...noteOnce(),
        ...(turn.request ? { request: turn.request } : {}), ...(turn.title ? { title: turn.title } : {}),
        ...(turn.titlePrivate !== undefined ? { titlePrivate: turn.titlePrivate } : {}) }, at);
    } else { run = unassignedAsk(run, office, who, "question", q, at, locale); continue; }
    open++;
  }
  return { run, open };
}

/**
 * 取りまとめ役がどの仕事への指示かを選ばず、候補が2件以上あった：この返事の依頼・完了の合図は実行せず、
 * どの仕事のことかを利用者に確かめる（受け付けた発言は記録に残っている）。答えは、出したときの候補で取りまとめ役へ渡す。
 */
function askWhichJob(run: OfficeRun, office: Office, who: Staff, rt: StaffRuntime, turn: LeadTurn, said: string,
    at: number, effects: OfficeEffect[], locale: Locale): OfficeRun {
  void effects;
  run = keepLeadText(run, office, who, rt, parseLeadDirectives(said).plain, at, locale);
  const list = (turn.choices ?? []).map((id, i) =>
    `${i + 1}. ${jobLabel(id === run.jobId ? run.usage.title : run.jobs?.find((j) => j.id === id)?.title, locale)}`).join("\n");
  // 同じ返事の依頼（道具の前に書いたものも）は送らない。送っていないことは利用者の記録に残し、取りまとめ役には
  // この質問の答えを渡す番で知らせる（会話共通の知らせに置くと、先に届いた別の仕事の報告の番で使われる）
  run = noteHeldDelegations(run, office, who, rt, parseLeadDirectives(said).delegations, at, locale);
  // 同じ返事の確認は、どの仕事のものか決まらないので受け付けず、宛先の決まらない記録として残す（記録から落とさない）
  const approvals = parseLeadDirectives(said).approvals;
  if (approvals.length) run = recordAsks(run, office, who, { approvals, questions: [] }, "unassigned", turn, at, locale).run;
  run = recordAsks(run, office, who, { approvals: [], questions: [jobT("jobs.whichJob", locale, { list })] }, "triage", turn, at, locale, jobWhichNote()).run;
  return setStaff(run, who.id, { status: "waiting", bubble: officeT("engine.answer", locale) });
}

/** どの仕事かを確かめる番で送らなかった依頼を、利用者の記録に残す（質問が閉じても消えない）。 */
function noteHeldDelegations(run: OfficeRun, office: Office, who: Staff, rt: StaffRuntime,
    last: ReturnType<typeof parseLeadDirectives>["delegations"], at: number, locale: Locale): OfficeRun {
  const held = rt.denied ? [] : unsentList(run, office, rt, last, true);
  if (!held.length) return run;
  const names = [...new Set(held.map((x) => x.name))].join(locale === "en" ? ", " : "・");
  return pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.askHeldDelegation", locale, { name: agentName(office, who), names }) });
}

/**
 * 選べない番号・取り消しの返事で、仕事が決まらないまま終える番の依頼。送らない（宛先の仕事が決まっていない）ことを利用者の記録に残し、
 * 取りまとめ役には送っていない事実だけを知らせる（依頼の本文と頼み直しの案内は付けない。次の番が別の仕事の報告でも、そこへ書き直させない）。
 */
function noteDroppedDelegations(run: OfficeRun, office: Office, who: Staff, rt: StaffRuntime, said: string, at: number, locale: Locale): OfficeRun {
  const dropped = rt.denied ? [] : unsentList(run, office, rt, parseLeadDirectives(said).delegations, true);
  if (!dropped.length) return run;
  const names = [...new Set(dropped.map((x) => x.name))].join(locale === "en" ? ", " : "・");
  run = pushLog(run, { kind: "system", staffId: null, at, text: officeT("engine.unsentKept", locale, { name: agentName(office, who), names }) });
  const note = jobDroppedNote(names);
  return run.jobNote?.includes(note) ? run : { ...run, jobNote: [run.jobNote, note].filter(Boolean).join("\n") };
}

/** 確認・質問の宛先の仕事が、いま生きていない提示中の質問があるか（その答えはどの AI にも渡さず、止めた指示に残す）。 */
export function orphanedQuestionOpen(run: OfficeRun): boolean {
  const shown = shownAsk(run);
  return !!shown && shown.kind === "question" && !askLive(run, shown);
}

/**
 * 利用者の発言が、どの質問への答えか。番号（画面が表示していた質問）で決め、本文や最新の質問からは推し量らない。
 * 番号の無い発言は、仕事に番号の無い会話（仕事が1つだけ）で質問が提示中のときだけ、その答えにする（前の版の会話の扱い）。
 * stale＝表示していた質問がもう提示中でない（答え済み・取り下げ・別の質問に替わった）／gone＝宛先の仕事が止まった・消えた。
 */
export function answerFate(run: OfficeRun, input: { askId?: string; routine?: unknown; planning?: boolean; resume?: unknown }):
    { kind: "answer"; ask: OfficeAsk } | { kind: "gone"; ask: OfficeAsk } | { kind: "stale"; job?: string } | undefined {
  if (input.routine || input.planning || input.resume) return undefined;
  if (input.askId !== undefined) {
    const a = run.asks?.find((x) => x.id === input.askId);
    if (!a || a.state !== "shown" || a.kind !== "question") return { kind: "stale", ...(a?.job ? { job: a.job } : {}) };
    return askLive(run, a) ? { kind: "answer", ask: a } : { kind: "gone", ask: a };
  }
  const shown = shownAsk(run);
  if (!shown || shown.kind !== "question" || numbered(run)) return undefined;
  return askLive(run, shown) ? { kind: "answer", ask: shown } : { kind: "gone", ask: shown };
}

/**
 * 渡せない答え（表示していた質問がもう無い・宛先の仕事が止まった）：別の仕事・新しい仕事への指示に格上げしない。
 * どの AI にも渡さず、元の仕事の番号を付けて「止めた指示」に残す（本人が選んで送り直したときだけ、新しい指示として渡す）。
 * 止めた指示が上限で残せないときは受け取らない（入力欄の文を残してもらう）。
 */
function keepAnswer(run: OfficeRun, office: Office, lead: Staff, fate: { kind: "gone"; ask: OfficeAsk } | { kind: "stale"; job?: string },
    text: string, at: number, locale: Locale, attached: boolean): OfficeRun {
  const job = fate.kind === "gone" ? fate.ask.job : fate.job, keepable = resumableText(text), gone = fate.kind === "gone";
  if (keepable && (run.pending?.length ?? 0) + (run.pausedRequests?.length ?? 0) >= MAX_PENDING) {
    return pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.questionGoneFull", locale, { name: agentName(office, lead) }) });
  }
  if (gone) run = removeAsks(run, new Set([fate.ask.id]));
  // 長すぎて止めた指示に残せない答えも、会話の記録には全文を残す（どの AI にも渡さない）
  run = pushLog(run, { kind: "boss", staffId: null, text, at, instruction: false });
  if (keepable) run = { ...run, pausedRequests: [...(run.pausedRequests ?? []), { text, at, target: requestTarget(office), ...(job ? { job } : {}) }] };
  if (gone) run = { ...run, jobNote: [run.jobNote, jobQuestionGoneNote()].filter(Boolean).join("\n") };
  if (run.staff[lead.id]?.status === "waiting" && !waitsForBoss(run, lead.id)) run = setStaff(run, lead.id, leadRest(run, locale));
  const key = gone ? (keepable ? "jobs.questionGone" : "jobs.questionGoneUnkept") : (keepable ? "jobs.answerStale" : "jobs.answerStaleUnkept");
  return pushLog(run, { kind: "system", staffId: null, at,
    text: jobT(key, locale, { name: agentName(office, lead) }) + (attached ? "\n" + jobT("jobs.questionGoneFiles", locale) : "") });
}

/** 取りまとめ役に見せる、候補の仕事の一覧の行。 */
function jobRows(run: OfficeRun, office: Office, choices: string[]): { title: string; state: JobRowState }[] {
  const names = (ids: string[]) => ids.map((id) => agentName(office, office.staff.find((s) => s.id === id))).join("・");
  return choices.flatMap((id): { title: string; state: JobRowState }[] => {
    if (id === run.jobId) {
      const got = new Set(currentReports(run).filter((r) => !r.uncertain).map((r) => r.staffId));
      const waiting = currentAwaiting(run).filter((s) => !got.has(s));
      return [{ title: aiJobTitle(run.usage.title, run.usage.titleDirect), state: waiting.length ? { kind: "waiting", names: names(waiting) }
        : got.size ? { kind: "ready" } : { kind: "current" } }];
    }
    const job = run.jobs?.find((j) => j.id === id);
    // 質問への答えを待つ間に止まった・消えた候補：番号の並びを保つため、選べない行として残す
    if (!job || job.state === "cancelled") return [{ title: job ? aiJobTitle(job.title, job.titleDirect) : "（もう無い仕事）", state: { kind: "gone" } }];
    if (job.state === "stopped") {
      return [{ title: aiJobTitle(job.title, job.titleDirect), state: { kind: "stopped", reports: run.reports.filter((r) => r.job === job.id).length, uncertain: !!job.uncertain } }];
    }
    const got = new Set(run.reports.filter((r) => r.job === job.id && !r.uncertain).map((r) => r.staffId));
    const waiting = job.staff.filter((s) => !got.has(s));
    return [{ title: aiJobTitle(job.title, job.titleDirect), state: waiting.length ? { kind: "waiting", names: names(waiting) } : { kind: "ready" } }];
  });
}

/** 取りまとめ役が番を終えたあとの状態（ほかの仕事を待っていれば「待ち」）。 */
function leadRest(run: OfficeRun, locale: Locale): Partial<StaffRuntime> {
  const shown = shownAsk(run);
  if (shown) return { status: "waiting", bubble: officeT(shown.kind === "approval" ? "engine.review" : "engine.answer", locale) };
  return (currentHasWork(run) || run.jobs?.some(isActive)) && !onlyHeld(run)
    ? { status: "waiting", bubble: officeT("boss.waitOthers", locale) } : { status: "idle", bubble: null };
}

/**
 * 残っているのが、利用者が話しかけるまで渡さない報告（会話の預かり・仕事ごとの預かり）だけか。
 * 担当の作業・渡せる報告・預かっていない動いている仕事があれば false。取りまとめ役が自動で待つものは無い（待ちにしない。定期実行も受け付ける）
 */
function onlyHeld(run: OfficeRun): boolean {
  const current = currentReports(run);
  // 報告を返し終えた担当は数えない（預かりの間に最後の報告が届いたら、待つものは無い）
  const reported = new Set(current.filter((r) => !r.uncertain).map((r) => r.staffId));
  return !currentAwaiting(run).some((id) => !reported.has(id)) && (!current.length || !!run.holdDelivery) &&
    !run.jobs?.some((j) => isActive(j) && !j.held);
}

/** 利用者の答え・発言で、会話の預かりと仕事ごとの預かりを両方解く（定期実行では呼ばない）。 */
function releaseHolds(run: OfficeRun): OfficeRun {
  if (!run.holdDelivery && !run.jobs?.some((j) => j.held)) return run;
  const next = { ...run };
  delete next.holdDelivery;
  if (next.jobs?.some((j) => j.held)) next.jobs = next.jobs.map(({ held: _held, ...j }) => j);
  return next;
}

/** 会話の預かりを、動いている仕事ごとの預かりに移す（いまの仕事に作業があれば止めて置く）。定期実行・本人の再開で使う。 */
function spreadHold(run: OfficeRun, at: number): OfficeRun {
  if (!run.holdDelivery) return run;
  if (currentHasWork(run)) run = parkCurrent(run, at, () => uid("job", at));
  // 報告を返し終えた担当は待つものから外す（報告はその仕事に残る。待ちに残すと、新しい仕事を取りまとめ役へ渡せない）
  const done = (id: string) => run.reports.some((r) => r.staffId === id && !r.uncertain && r.job === jobOf(run, id)?.id);
  const next = { ...run, awaiting: run.awaiting.filter((id) => !done(id)),
    jobs: run.jobs?.map((j) => (isActive(j) ? { ...j, held: true as const } : j)) };
  delete next.holdDelivery;
  return next;
}

/** 取りまとめ役にまだ渡していない報告（いまの仕事と動いている仕事の報告）。止めた・取り消した仕事の報告は入れない。 */
function undelivered(run: OfficeRun): OfficeReport[] {
  return run.reports.filter((r) => !r.job || !run.jobs?.length || run.jobs.some((j) => j.id === r.job && isActive(j)));
}

/**
 * 番が返事を終えずに外れたとき（失敗・停止・取り下げ・開き直し）、その番に添えた仕事の知らせを戻す
 * （次に取りまとめ役へ送る番でもう一度添える。送れなかった・読んだか分からない）。戻したら番からは外す（二度戻さない）。
 * 仕事や報告を預かるか（keepsJobs）とは関係なく戻す。同じ文の知らせは1つにまとめる。
 */
function returnTurnNote(run: OfficeRun): OfficeRun {
  const note = run.leadTurn?.jobNote;
  if (!note) return run;
  const { jobNote: _n, ...turn } = run.leadTurn!;
  const lines = [...new Set([...(run.jobNote ?? "").split("\n"), ...note.split("\n")].filter(Boolean))];
  return { ...run, leadTurn: turn, jobNote: lines.join("\n") };
}

/**
 * 仕事を預からない会話で、返事を終えずに閉じた番を外す（知らせは returnTurnNote で戻す）。
 * 残すと、その番の答えを「渡している途中」と見て「届いたか分からない」にせず、渡した報告の依頼の記録を次の仕事の番号に結び付けてしまう。
 */
function dropTurn(run: OfficeRun): OfficeRun {
  run = returnTurnNote(run);
  if (!run.leadTurn) return run;
  const next = { ...run };
  delete next.leadTurn;
  return next;
}

/**
 * 許可を断って止まった取りまとめ役の番を、返事を終えなかった番として片づける（finishTurn が番を読む前に呼ぶ）。
 * 知らせは戻す。渡していた報告は受け取ったか分からないので、いまの仕事に戻して預かる（次に利用者が話しかけたときに見せ直す）。
 * 渡していた答えは、ここで「届いたか分からない」にする（答えを渡している途中と見て、そろった報告を止めないように）。
 * 番の記録は外す（途中の文の振り分けの選択・取り消しを実行しない）。
 */
function closeRefusedTurn(run: OfficeRun, name: string, at: number, locale: Locale): OfficeRun {
  run = returnTurnNote(run);
  const turn = run.leadTurn;
  if (!turn) return run;
  const n = turn.job === run.jobId ? turn.delivered?.length ?? 0 : 0;
  run = restoreDelivered(run, true);
  if (n) {
    run = { ...run, holdDelivery: true };
    run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.deliveryHeld", locale, { name, n }) });
  }
  return markUnknown(run, at, locale);
}

/**
 * 止まった返事の途中の文から合図を外す。外したあとに合図の形ができたら、それも外す
 * （[[完[[完了]]了]] のような入れ子で、外したあとに完了・振り分けの合図が残って実行されないように）。外しきれなければ文を残さない。
 */
function stoppedDraft(text: string): string {
  let draft = text;
  for (let i = 0; i < 20; i++) {
    const next = unfinishedPlain(parseJobChoice(draft).text);
    if (next === draft) return draft;
    draft = next;
  }
  return "";
}

/** 番が失敗・停止したとき、その番に渡していた報告を、いまの仕事の報告に戻す（止めた仕事として残すため）。 */
function restoreDelivered(run: OfficeRun, uncertain = false): OfficeRun {
  run = returnTurnNote(run);
  const turn = run.leadTurn;
  if (!turn) return run;
  const next = { ...run };
  delete next.leadTurn;
  // 番で渡した答えは戻さない（取りまとめ役が読んだか分からない。markUnknown が「届いたか分からない」として残す）
  if (!turn.delivered?.length || turn.job !== run.jobId) return next;
  const have = new Set(run.reports.flatMap((r) => (r.id ? [r.id] : [])));
  return { ...next, reports: [...turn.delivered.filter((r) => !r.id || !have.has(r.id)).map((r) => {
    const { job: _j, ...rest } = r;
    return uncertain ? { ...rest, uncertain: true as const } : rest;
  }), ...run.reports] };
}

/** 報告を預かる：番号を付け、どの相談のための調べ物かも番号で覚える（turn は、宛先の分からない依頼を書いた番） */
function keepReport(run: OfficeRun, report: OfficeReport, at: number, turn?: string): OfficeRun {
  return noteReport({ ...run, reports: [...run.reports, { ...report, id: uid("res", at) }] }, turn);
}

/** 報告に番号を付ける（取りまとめ役のどの番に渡したかを照合するため）。 */
function withReportIds(run: OfficeRun, at: number): OfficeRun {
  if (run.reports.every((r) => r.id)) return run;
  return { ...run, reports: run.reports.map((r) => (r.id ? r : { ...r, id: uid("res", at) })) };
}

/**
 * 取りまとめ役の番が途中で止まり、実行されたか分からないまま止めた依頼の担当か（いまの仕事の中だけ）。
 * どの仕事への指示かをまだ決めていない番（候補の一覧を渡した番）では、候補のどの仕事で止めた依頼でも頼み直さない
 * （道具で頼んだあとに [[対象:番号]] で止めた仕事を選ぶと、同じ依頼を2回送ってしまう）。
 */
function heldFor(run: OfficeRun, staffId: string): boolean {
  const jobs = new Set<string | undefined>([run.jobId, ...(run.leadTurn?.choices ?? [])]);
  return !!run.heldDispatch?.some((h) => h.staff === staffId && jobs.has(h.job));
}

/** 頼み直さなかったことを、画面と取りまとめ役の次の番に伝える。 */
function noteHeld(run: OfficeRun, office: Office, staff: Staff, at: number, locale: Locale): OfficeRun {
  const name = agentName(office, staff);
  run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.dispatchHeld", locale, { name }) });
  return { ...run, jobNote: [run.jobNote, dispatchHeldNote(name)].filter(Boolean).join("\n") };
}

/**
 * 利用者がその担当の依頼を再開した・直接話しかけた：頼み直さない記録を外す。
 * 外すのは、再開した依頼の記録（task）か、直接話しかけたときのいまの仕事の記録（job）だけ。
 * 同じ担当でも、別の仕事で止めた依頼の記録は残す（その仕事の中で取りまとめ役が頼み直さないように）。
 */
function releaseHeld(run: OfficeRun, staffId: string, which: { task: string } | { job: string | undefined }): OfficeRun {
  const hit = (h: NonNullable<OfficeRun["heldDispatch"]>[number]) => h.staff === staffId &&
    ("task" in which ? h.task === undefined || h.task === which.task : h.job === undefined || h.job === which.job);
  if (!run.heldDispatch?.some(hit)) return run;
  const held = run.heldDispatch.filter((h) => !hit(h));
  const next = { ...run };
  if (held.length) next.heldDispatch = held; else delete next.heldDispatch;
  return next;
}

/** 返事待ちの間の受け付けを使っている会話か（止めた仕事の記録を残す）。使っていなければ、今までどおり閉じる。 */
function keepsJobs(run: OfficeRun): boolean {
  // 受け取り不明の報告を預かっている・渡し直している間は、受け付けの設定を切っても同じに扱う（2回目の失敗で報告を失わない）
  return !!run.parallel || !!run.jobs?.length || !!run.holdDelivery || run.reports.some((r) => r.uncertain) ||
    !!run.leadTurn?.delivered?.some((r) => r.uncertain);
}

/**
 * 番号の無い会話（仕事が1つだけ）で、利用者の確認・答えを待っているか。そのあいだは報告・預かった指示を渡さない。
 * 番号の付いた会話では、待つのは確認・質問を出した仕事だけ（ほかの仕事は止めない）。
 */
function bossBlocks(run: OfficeRun): boolean {
  return !numbered(run) && anyWaiting(run);
}

/** 完全自動で、この確認・質問に利用者の代わりに答えられるか（どの仕事かを確かめる質問は答えない。回数の上限まで）。 */
function canAuto(run: OfficeRun, ask: OfficeAsk): boolean {
  if (ask.route !== "job") return false;
  return ask.kind === "approval" ? (run.autoApprovals ?? 0) < MAX_AUTO_APPROVALS : (run.autoAnswers ?? 0) < MAX_AUTO_ANSWERS;
}

/** 質問の行を、確認・質問の番号のまま記録に足す（同じ番号の行があれば足さない）。 */
function pushQuestionLine(run: OfficeRun, ask: OfficeAsk, at: number, answered: boolean): OfficeRun {
  if (run.log.some((m) => m.id === ask.id)) return run;
  return { ...run, log: trimMoved(run.officeId, [...run.log, { id: ask.id, kind: "question" as const, staffId: ask.staffId, text: ask.text, at, answered,
    ...(ask.agent ? { agent: ask.agent } : {}) }]) };
}

/** 完全自動：利用者の代わりの答えを付ける（届けるのは collectReports。題・書かれていた内容・見せるはずだったファイルを記録に残す）。 */
function autoAnswerAsk(run: OfficeRun, ask: OfficeAsk, at: number, locale: Locale): OfficeRun {
  if (ask.kind === "approval") {
    run = { ...run, cheerAt: at, autoApprovals: (run.autoApprovals ?? 0) + 1 };
    run = pushLog(run, { kind: "system", staffId: null, text: officeT("engine.autoApproved", locale, { title: ask.text, detail: approvalDetail(ask.body ?? "", ask.file ?? null, locale) }), at });
    return updateAsk(run, ask.id, { state: "answered", answer: AUTO_OK(ask.text), auto: true });
  }
  run = pushQuestionLine(run, ask, at, true);
  run = pushLog({ ...run, autoAnswers: (run.autoAnswers ?? 0) + 1 }, { kind: "system", staffId: null, text: officeT("engine.autoAnswered", locale), at });
  return updateAsk(run, ask.id, { state: "answered", answer: AUTO_ANSWER, auto: true });
}

/**
 * 確認・質問を1件ずつ利用者に出す（会話全体で提示中は1件）。宛先の仕事が止まった・取り消された・閉じたものは渡さない：
 * 未提示・確認は外して記録で知らせ、回答済みの質問は答えを止めた指示に残す（提示中の質問は、答えが来たら止めた指示に残す）。
 * 完全自動（mayAuto）では、宛先の決まった確認・質問に利用者の代わりの答えを付ける。
 * 取り消しで提示中の確認・質問が外れた直後（askPause）は、利用者の次の発言まで出さない（打ちかけの答えを別の質問に入れない）。
 */
function presentAsks(run: OfficeRun, office: Office, at: number, effects: OfficeEffect[], locale: Locale, mayAuto: boolean): OfficeRun {
  if (!run.asks?.length) return run;
  const lead = leadOf(office);
  const closed = new Set<string>();
  let kept = 0;
  for (const a of run.asks) {
    if (a.route !== "job" || askLive(run, a)) continue;
    if (a.state === "held" || (a.kind === "approval" && (a.state === "shown" || a.state === "answered")) || (a.state === "answered" && a.auto)) {
      closed.add(a.id);
    } else if (a.state === "answered" && a.answer) {
      const text = a.answer.startsWith(BOSS_PREFIX) ? a.answer.slice(BOSS_PREFIX.length) : a.answer;
      if (!resumableText(text)) { closed.add(a.id); continue; }
      if ((run.pending?.length ?? 0) + (run.pausedRequests?.length ?? 0) >= MAX_PENDING) continue;
      run = { ...run, pausedRequests: [...(run.pausedRequests ?? []), { text, at, target: requestTarget(office), ...(a.job ? { job: a.job } : {}) }] };
      closed.add(a.id);
      kept++;
    }
  }
  if (closed.size) {
    run = removeAsks(run, closed);
    const n = closed.size - kept;
    if (n > 0) run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.askClosed", locale, { n }) });
    if (kept) run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.answerKept", locale, { n: kept }) });
  }
  if (!lead || run.askPause || shownAsk(run)) return run;
  for (let next = run.asks?.find((a) => a.state === "held"); next; next = run.asks?.find((a) => a.state === "held")) {
    const level = autoLevelOf(office);
    if (mayAuto && level === "full" && canAuto(run, next)) { run = autoAnswerAsk(run, next, at, locale); continue; }
    if (level === "full" && next.route === "job") run = noteAutoLimit(run, next.kind === "approval" ? "autoApprovals" : "autoAnswers", next.kind === "approval" ? MAX_AUTO_APPROVALS : MAX_AUTO_ANSWERS, at, locale);
    run = updateAsk(run, next.id, { state: "shown" });
    const name = agentName(office, office.staff.find((s) => s.id === next!.staffId) ?? lead);
    if (run.staff[lead.id] && run.staff[lead.id].status !== "working") {
      run = setStaff(run, lead.id, { status: "waiting", bubble: officeT(next.kind === "approval" ? "engine.review" : "engine.answer", locale) });
    }
    if (next.kind === "question") {
      run = pushQuestionLine(run, next, at, false);
      const title = officeT("engine.question", locale, { name });
      run = pushNotice(office, run, next.staffId, title, at);
      effects.push({ t: "attention", staffId: next.staffId, title, body: clip(next.text, 80) });
    } else {
      run = pushNotice(office, run, next.staffId, name + " · " + officeT("engine.reviewNotice", locale, { title: next.text }), at);
      effects.push({
        t: "attention", staffId: next.staffId,
        title: name + " · " + officeT("engine.reviewReady", locale),
        body: clip(next.text, 80),
        ask: { tag: `approval:${next.id}`, actions: [{ id: "ok", label: officeT("approval.ok", locale) }, { id: "open", label: officeT("notify.open", locale) }] },
      });
    }
    break;
  }
  return run;
}

/**
 * 答えを渡した番（LeadTurn・送る前の TurnPlan）に載っていない「渡している途中」の答えは、番が返事を終えずに閉じた
 * （失敗・停止・取り消し・開き直し）：届いたか分からない。同じ番号と答えのまま残し、アプリは自動で送り直さない。
 */
function markUnknown(run: OfficeRun, at: number, locale: Locale): OfficeRun {
  const live = new Set([...(run.leadTurn?.answers ?? []), ...(run.turnPlan?.answers ?? [])]);
  const lost = run.asks?.filter((a) => a.state === "sending" && !live.has(a.id)) ?? [];
  if (!lost.length) return run;
  const ids = new Set(lost.map((a) => a.id));
  run = { ...run, asks: run.asks!.map((a) => (ids.has(a.id) ? { ...a, state: "unknown" as const } : a)) };
  return pushLog(trimAskRecords(run), { kind: "system", staffId: null, at, text: jobT("jobs.answerUnknown", locale, { n: lost.length }) });
}

/**
 * 前の版の記録（開いた質問の行・確認の枠・質問と仕事の結び付き・後送り・完全自動の答えの印）を、確認・質問の正本へ移す。
 * 元の仕事が記録から分かるものだけ結び付け、分からないものは推し量らずに「宛先の決まらない記録」として残す。何度呼んでも同じ。
 */
function adoptLegacy(run: OfficeRun, office: Office, at: number, locale: Locale): OfficeRun {
  const has = new Set((run.asks ?? []).map((a) => a.id));
  const lines = run.log.filter((m) => m.kind === "question" && !m.answered && !has.has(m.id));
  const ap = run.approval && !has.has(run.approval.id) ? run.approval : null;
  if (!lines.length && !ap && !run.autoAnswering && !run.leadTurn?.asks?.length && !run.deferredAsks?.length &&
      run.questionJob === undefined && run.questionId === undefined && run.questionNote === undefined) return run;
  const lead = leadOf(office);
  const asks: OfficeAsk[] = [...(run.asks ?? [])];
  const revOf = (job: string | undefined): number | undefined => job === undefined ? (run.jobId === undefined ? run.jobRev ?? 0 : undefined)
    : job === run.jobId ? run.jobRev ?? 0 : (() => { const j = run.jobs?.find((x) => x.id === job && !x.state); return j ? j.rev ?? 0 : undefined; })();
  const multi = numbered(run);
  let unassigned = 0, unknown = 0;
  const push = (a: Omit<OfficeAsk, "staffId"> & { staffId?: string }) => {
    if (a.state === "unassigned") unassigned++;
    if (a.state === "unknown") unknown++;
    asks.push({ ...a, staffId: a.staffId ?? lead?.id ?? "" });
  };
  if (ap) {
    push({ id: ap.id, route: "job", kind: "approval", text: ap.title, body: ap.body, file: ap.file, staffId: ap.staffId, at: ap.at,
      ...(multi ? { state: "unassigned" as const, rev: run.jobRev ?? 0 } : { state: "held" as const, rev: run.jobRev ?? 0 }) });
  }
  for (const m of lines) {
    // 番号の付いた会話：仕事を決めて聞いた質問（番号が記録と合うもの）だけ、その仕事に結び付けて提示中のまま残す。
    // その仕事がもう止まっていれば、答えはどの AI にも渡さず止めた指示に残る（answerFate の gone）
    const bound = multi && run.questionId === m.id ? run.questionJob : undefined;
    const base = { id: m.id, route: "job" as const, kind: "question" as const, text: m.text, staffId: m.staffId ?? undefined, at: m.at, ...(m.agent ? { agent: m.agent } : {}) };
    if (bound) push({ ...base, state: "shown", job: bound, rev: revOf(bound) ?? run.jobRev ?? 0, ...(run.questionNote ? { note: run.questionNote } : {}) });
    else if (multi) push({ ...base, state: "unassigned", rev: run.jobRev ?? 0 });
    else push({ ...base, state: "held", rev: revOf(undefined) ?? 0 });
  }
  if (run.autoAnswering && !asks.some((a) => a.id === run.autoAnswering)) {
    const m = run.log.find((x) => x.id === run.autoAnswering);
    push({ id: run.autoAnswering, route: "job", kind: "question", text: m?.text ?? "", rev: run.jobRev ?? 0, at: m?.at ?? at, state: "unknown", answer: AUTO_ANSWER, auto: true });
  }
  for (const d of run.leadTurn?.asks ?? []) {
    push({ id: uid(d.kind === "approval" ? "a" : "m", at), route: "job", kind: d.kind, text: d.text, rev: run.jobRev ?? 0, at: d.at, state: "unknown", ...(d.job ? { job: d.job } : {}) });
  }
  for (const d of run.deferredAsks ?? []) {
    const rev = d.text ? revOf(d.job) : undefined;
    push({ id: uid(d.kind === "approval" ? "a" : "m", at), route: "job", kind: d.kind, text: d.text, at: d.at, ...(d.job ? { job: d.job } : {}),
      ...(rev === undefined ? { state: "unassigned" as const, rev: run.jobRev ?? 0 } : { state: "held" as const, rev }) });
  }
  // 番号の無い会話：確認を先に、次に新しい質問から1件を出す（残りは順に出す）
  const next: OfficeRun = { ...run, asks };
  delete next.autoAnswering; delete next.deferredAsks; delete next.questionJob; delete next.questionId; delete next.questionNote;
  if (next.leadTurn?.asks) { const { asks: _a, ...turn } = next.leadTurn; next.leadTurn = turn; }
  let out = trimAskRecords(next);
  if (!multi && !shownAsk(out)) {
    const first = out.asks?.find((a) => a.state === "held" && a.kind === "approval") ?? out.asks?.findLast((a) => a.state === "held" && a.kind === "question");
    if (first) out = updateAsk(out, first.id, { state: "shown" });
  }
  if (unassigned) out = pushLog(out, { kind: "system", staffId: null, at, text: jobT("jobs.askUnassignedOld", locale, { n: unassigned }) });
  if (unknown) out = pushLog(out, { kind: "system", staffId: null, at, text: jobT("jobs.answerUnknown", locale, { n: unknown }) });
  return out;
}

/** 予算で止めた：まだ渡していない答えを渡さずに外す（質問への答えは止めた指示に残す。残せないものは記録で知らせる）。 */
function parkAnswers(run: OfficeRun, office: Office, at: number, locale: Locale): OfficeRun {
  const waiting = run.asks?.filter((a) => a.state === "answered") ?? [];
  if (!waiting.length) return run;
  let kept = 0;
  for (const a of waiting) {
    const text = a.answer?.startsWith(BOSS_PREFIX) ? a.answer.slice(BOSS_PREFIX.length) : "";
    if (a.kind !== "question" || a.auto || !resumableText(text) || (run.pending?.length ?? 0) + (run.pausedRequests?.length ?? 0) >= MAX_PENDING) continue;
    run = { ...run, pausedRequests: [...(run.pausedRequests ?? []), { text, at, target: requestTarget(office), ...(a.job ? { job: a.job } : {}) }] };
    kept++;
  }
  run = removeAsks(run, new Set(waiting.map((a) => a.id)));
  if (kept) run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.answerKept", locale, { n: kept }) });
  if (waiting.length > kept) run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.askClosed", locale, { n: waiting.length - kept }) });
  return run;
}

/** どの仕事かを確かめる質問への答えを、出したときの候補のまま振り分けの番として渡す（候補を出し直さない）。 */
function deliverTriage(run: OfficeRun, lead: Staff, ask: OfficeAsk, effects: OfficeEffect[], locale: Locale): OfficeRun {
  // 止まった・取り消した候補は、番号の並びを保ったまま選べない印にする（選ばれたら「選べない番号」として扱う）
  const choices = triageChoices(run, ask);
  run = updateAsk(run, ask.id, { state: "sending" });
  run = { ...run, turnPlan: { ...run.turnPlan, answers: [...(run.turnPlan?.answers ?? []), ask.id],
    ...(choices.length ? { choices, ...(ask.title ? { title: ask.title } : {}), ...(ask.titlePrivate !== undefined ? { titlePrivate: ask.titlePrivate } : {}) } : {}) } };
  run = setStaff(run, lead.id, { status: "working", bubble: officeT("engine.thinking", locale), ...clearTurn() });
  // 本文は利用者の答えのまま（利用者の発言として扱う判定・送る前の照合を変えない）。知らせは前に添える
  effects.push({ t: "send", staffId: lead.id, text: ask.answer ?? "", ...(ask.note ? { before: ask.note } : {}), answers: [ask.id] });
  return run;
}

/** 停止を頼んだ担当を、止まったと確かめるまで覚えておく。 */
function markStopping(run: OfficeRun, ids: string[]): OfficeRun {
  if (!ids.length) return run;
  return { ...run, stopping: [...new Set([...(run.stopping ?? []), ...ids])] };
}

/** その仕事だけを取り消し、作業中の担当に停止を頼む。ほかの仕事は止めない。 */
function cancelAndStop(run: OfficeRun, office: Office, id: string, at: number, effects: OfficeEffect[], locale: Locale, by: "user" | "lead", leadStop?: Staff): OfficeRun {
  const raw = id === run.jobId ? run.usage.title : run.jobs?.find((j) => j.id === id)?.title;
  const rawDirect = id === run.jobId ? run.usage.titleDirect : run.jobs?.find((j) => j.id === id)?.titleDirect;
  const c = cancelJob(run, id, at, () => uid("job", at));
  run = c.run === run ? run : markCancelledJob(c.run, id);
  const asked: string[] = [];
  for (const sid of c.halted) {
    const member = office.staff.find((s) => s.id === sid && !s.lead);
    const rt = run.staff[sid];
    if (!member || !rt) continue;
    if (rt.status === "working" || rt.started || hasProviderWork(rt)) {
      run = keepUnfinished(run, office, member, rt, at, locale, true);
      effects.push({ t: "stop", staffId: sid });
      asked.push(sid);
    }
    run = endDelegation(run, sid, "stopped", at, by);
    run = setStaff(run, sid, { status: "idle", started: false, bubble: null, ...clearTurn() });
    run = { ...run, permissions: run.permissions.filter((p) => p.staffId !== sid) };
  }
  // 利用者が取り消した仕事に向けて取りまとめ役が書いている番も止める（取り消した仕事のために動き続けない・使用量を使い続けない）。
  // 番の途中の文は記録に残すが、中の合図（依頼・完了・選択）は実行しない。番に添えた知らせは次の番へ戻す。
  // 番で渡した答えは、取りまとめ役が読んだか分からないので「届いたか分からない」として残し、自動では送り直さない。
  // 取りまとめ役が止まったと確かめるまで、この仕事は「取り消し中」のまま残す（確かめられなければ「止まったか分からない」）。
  // ほかの仕事の報告は預からない（holdDelivery を付けない）：取り消しは失敗ではないので、ほかの仕事はそのまま続ける
  if (leadStop) {
    const lrt = run.staff[leadStop.id];
    if (lrt) run = keepUnfinished(run, office, leadStop, lrt, at, locale, true);
    run = returnTurnNote(run);
    if (run.leadTurn) { run = { ...run }; delete run.leadTurn; }
    run = markUnknown(run, at, locale);
    run = setStaff(run, leadStop.id, { status: "idle", bubble: null, ...clearTurn(), started: false });
    run = { ...run, permissions: run.permissions.filter((p) => p.staffId !== leadStop.id),
      jobs: run.jobs?.map((j) => (j.id === id && j.state === "cancelled" ? { ...j, halted: [...new Set([...(j.halted ?? []), leadStop.id])] } : j)) };
    effects.push({ t: "stop", staffId: leadStop.id });
    asked.push(leadStop.id);
  }
  run = markStopped(markStopping(run, asked), id);
  // 取り消した仕事の確認・まだ出していない質問・自動の答えは取り下げる（答え・OK をほかの仕事に渡さない）。
  // 提示中の質問は開いたまま残す：番号つきで届いた答えは、どの AI にも渡さず元の仕事の番号を付けて止めた指示に残す（answerFate の gone）。
  // 利用者が書いた答え（まだ渡していないもの）は presentAsks が止めた指示に残す。届いたか分からない記録は残す。
  // 提示中の確認が外れたら、次の確認・質問は利用者の次の発言のあとで出す（押しかけた OK を別の確認に入れない）
  const mine = (run.asks ?? []).filter((a) => a.route === "job" && a.job === id &&
    (a.state === "held" || (a.kind === "approval" && (a.state === "shown" || a.state === "answered")) || (a.state === "answered" && a.auto)));
  if (mine.length) {
    const wasShown = mine.some((a) => a.state === "shown");
    run = removeAsks(run, new Set(mine.map((a) => a.id)));
    if (wasShown) run = { ...run, askPause: true };
    run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.askClosed", locale, { n: mine.length }) });
  }
  if (by === "user") run = { ...run, jobNote: [run.jobNote, jobCancelledNote(aiJobTitle(raw, rawDirect))].filter(Boolean).join("\n") };
  run = pruneJobs(run);
  const gone = !run.jobs?.some((j) => j.id === id);
  return pushLog(run, { kind: "system", staffId: null, at, text: jobT(gone ? "jobs.cancelled" : "jobs.cancelling", locale, { title: jobLabel(raw, locale) }) });
}

/** 全体の停止・取りまとめ役の失敗・会社の切り替えで、仕事の記録を「止めた仕事」として残す。 */
function haltAll(run: OfficeRun, at: number, locale: Locale, stopped: string[], uncertain = false): OfficeRun {
  run = markStopping(run, stopped);
  run = haltJobs(restoreDelivered(run), at, () => uid("job", at), uncertain);
  const kept = run.jobs?.filter((j) => j.state === "stopped" && run.reports.some((r) => r.job === j.id)).length ?? 0;
  return kept ? pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.halted", locale, { n: kept }) }) : run;
}

/** 報告がそろって、取りまとめ役へいま渡せる仕事があるか（いまの仕事か、止めて置いた仕事）。 */
function readyToDeliver(run: OfficeRun): boolean {
  // 利用者の答えを待っている仕事は数えない（答えがそろうまで、その仕事の報告は渡さない）
  if (run.asks?.some((a) => a.state === "answered" && (a.route === "triage" ||
    (askLive(run, a) && !jobWaits(run, a.job) && !run.jobs?.some((j) => j.id === a.job && j.held))))) return true;
  const current = currentAwaiting(run);
  const reports = currentReports(run);
  // 受け取り不明で戻した前の報告は、同じ担当への新しい依頼の報告として数えない
  if (!jobWaits(run, run.jobId) && current.length && current.every((id) => reports.some((r) => r.staffId === id && !r.uncertain))) return true;
  return !!run.jobs?.some((job) => jobReady(run, job) && !jobWaits(run, job.id));
}


// 同じターンで許可待ちから戻る時だけ、開始時刻と使用量を引き継ぐ。
function clearTurn() {
  return { draft: "", carried: undefined, begun: undefined, planning: undefined, compaction: undefined, steerTurn: undefined, tools: {}, turnAt: null, activityAt: undefined, turnIn: 0, turnOut: 0, latestInput: undefined, latestCacheMinutes: undefined, turnSource: undefined, denied: undefined, unsent: undefined };
}

export function emptyStaffRuntime(): StaffRuntime {
  return {
    status: "idle",
    bubble: null,
    task: null,
    draft: "",
    tools: {},
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cliSessionId: null,
    started: false,
    turnIn: 0,
    turnOut: 0,
  };
}

export function emptyRun(office: Office): OfficeRun {
  const staff: Record<string, StaffRuntime> = {};
  for (const s of office.staff) staff[s.id] = emptyStaffRuntime();
  return {
    officeId: office.id,
    staff,
    log: [],
    approval: null,
    permissions: [],
    deliveries: [],
    notices: [],
    inbox: [],
    cheerAt: 0,
    usage: { leadTurns: 0, staffTurns: 0, inputTokens: 0, outputTokens: 0, startedAt: null, activeMs: 0, activeSince: null },
    awaiting: [],
    reports: [],
    busy: false,
    briefed: false,
  };
}

/** AIが増えた・減ったあとに、状態の持ち主をそろえる。開き直したときの「動いている」も戻す。 */
// 以前の確認・質問は、別の AI への承認として使わない。内容は記録に残す。
export function separateReviews(run: OfficeRun, locale: Locale): OfficeRun {
  const ap = run.approval;
  const log = run.log.map((m) => m.kind === "question" && !m.answered
    ? { ...m, kind: "lead" as const } : m);
  if (ap) log.push({ id: ap.id + ".original", at: ap.at, staffId: ap.staffId, kind: "system",
    text: [ap.title, ap.body, ap.file].filter(Boolean).join("\n") });
  if (ap || log.some((m, i) => m !== run.log[i])) {
    log.push({ id: uid("m", Date.now()), at: Date.now(), kind: "system", staffId: null,
      text: officeT("staff.detached", locale) });
  }
  const staff = { ...run.staff };
  for (const [id, state] of Object.entries(staff)) {
    if (waitsForBoss(run, id)) staff[id] = { ...state, status: "idle", bubble: null };
  }
  // 前の AI に向けた確認・質問は、宛先の決まらない記録にする（答え・OK を別の AI に渡さない）
  const asks = run.asks?.map((a) => (a.state === "held" || a.state === "shown" ? { ...a, state: "unassigned" as const } : a));
  return { ...run, staff, log: trimMoved(run.officeId, log), approval: null, reviewRoster: undefined, ...(asks ? { asks } : {}) };
}

/** 終了の合計が届く前に止めた場合は、受け取った途中の数だけを明細に残す。 */
function interruptedUsage(run: OfficeRun, staff: Staff, rt: StaffRuntime, at: number, keep?: Retention) {
  if (rt.status !== "working" && rt.status !== "waiting") return run;
  const input = Number.isSafeInteger(rt.turnIn) && rt.turnIn > 0 ? rt.turnIn : 0;
  const output = Number.isSafeInteger(rt.turnOut) && rt.turnOut > 0 ? rt.turnOut : 0;
  if (!input && !output) return run;
  const source = rt.turnSource?.provider === staff.provider ? rt.turnSource : staff;
  return { ...run, history: appendUsage(run.history, at, input, output, null,
    usageDetail(source, null, input, output), keep) };
}

export function reconcileRun(run: OfficeRun, office: Office, opts: { afterRestart?: boolean; locale?: Locale; previous?: Office; keep?: Retention } = {}): OfficeRun {
  run = markDirectTitles(bindLegacyNotes(run, office));
  if (opts.previous && manualChanged(opts.previous,office)) run = markPrivateQuotes(opts.previous,run);
  if (opts.afterRestart) run = interruptDelegations(run, Date.now());
  run = adoptLegacy(run, office, Date.now(), opts.locale ?? "ja");
  // 開き直す前に返事を終えていなかった番の知らせは戻す（受け付けを使っていない会話でも）
  if (opts.afterRestart) run = returnTurnNote(run);
  // 開き直すと AI はもういない。動いていた仕事は、受け取っていた報告ごと「止めた仕事」として残す（止まったかは確かめられない）
  if (opts.afterRestart && keepsJobs(run)) {
    const at = Date.now();
    const leadId = office.staff.find((s) => s.lead)?.id;
    run = haltJobs(restoreDelivered(run), at, () => uid("job", at), true, !!leadId && run.staff[leadId]?.status === "working");
    run = { ...run };
    delete run.stopping;
  }
  if (run.reviewRoster && run.reviewRoster !== rosterKey(office)) run = separateReviews(run, opts.locale ?? "ja");
  const staff: Record<string, StaffRuntime> = {};
  for (const s of office.staff) {
    const current = run.staff[s.id] ?? emptyStaffRuntime();
    if (opts.afterRestart) {
      const at = current.activityAt;
      const now = Date.now();
      run = interruptedUsage(run, s, current, at && Number.isSafeInteger(at) && at > 0 && at <= now ? at : now, opts.keep);
    }
    const cur = opts.previous ? switchProvider(run, opts.previous, office, s, current) : current;
    staff[s.id] = opts.afterRestart
      ? {
          ...cur,
          started: false,
          providerTasks: undefined,
          ...clearTurn(),
          bubble: null,
          // 開き直すと AI は止まっている。動いていた人は「止まった」ことが分かるよう待機に戻す
          // 確認・質問で利用者を待っている人だけ「待ち」のまま（報告待ち・許可待ちは、相手の AI がもういない）
          status: cur.status === "working" || (cur.status === "waiting" && !waitsForBoss(run, s.id)) ? "idle" : cur.status,
        }
      : cur;
  }
  const ids = new Set(office.staff.map((s) => s.id));
  const next: OfficeRun = {
    ...run,
    staff,
    checkingRecipient: opts.afterRestart ? undefined : run.checkingRecipient,
    awaiting: opts.afterRestart ? [] : run.awaiting.filter((id) => ids.has(id)),
    pending: run.pending ?? [],
    waitingFiles: opts.afterRestart ? reselectFiles(run.waitingFiles) : run.waitingFiles,
    reports: opts.afterRestart ? run.reports.filter((r) => r.job && run.jobs?.some((j) => j.id === r.job)) : run.reports,
    permissions: opts.afterRestart ? [] : run.permissions.filter((p) => ids.has(p.staffId)),
    // 名簿から消えた人の会話は持ち続けない（消した人の分だけ保存が膨らみ続けるため）
    threads: Object.fromEntries(Object.entries(run.threads ?? {}).filter(([id]) => ids.has(id))),
  };
  // 開き直すと待っていた AI はもういない。止めて置いた仕事も、動いていた扱いで戻さない。
  if (opts.afterRestart) {
    delete next.jobId; delete next.jobAt; delete next.busyNote; delete next.leadTurn; delete next.turnPlan; delete next.pendingTriage; delete next.stopping;
  }
  if (next.jobs) {
    const synced = syncJobs(next, ids);
    if (synced.jobs) next.jobs = synced.jobs; else delete next.jobs;
    next.reports = synced.reports;
  }
  if (next.stopping) {
    const stopping = next.stopping.filter((id) => ids.has(id));
    if (stopping.length) next.stopping = stopping; else delete next.stopping;
  }
  // 前の接続の残量と自動の再開先を、新しい接続のものとして表示・利用しない。
  if (opts.previous && office.staff.some(s => s.cliProfile !== opts.previous?.staff.find(p => p.id === s.id)?.cliProfile)) {
    delete next.limits;
    delete next.limitWait;
    delete next.continuation;
  }
  // 開き直す前に預かった文は自動送信せず、本人が読み直してから再開する。
  if (opts.afterRestart) Object.assign(next, pausePending(next, office, Date.now(), opts.locale ?? "ja"));
  if (opts.afterRestart && run.busy) {
    next.busy = false;
    next.interruption = {
      workers:office.staff.filter(s => run.staff[s.id]?.status === "working").length,
      awaiting:run.awaiting.length, approvals:run.permissions.length, held:run.reports.length,
    };
    // 会話の番号が届く前に閉じた・前の版の印のままなら、次に頼む AI は前の話を知らない。
    // ここで伝えたときは古い番号も外し、起動のときに同じ知らせを重ねない。
    const lead = leadOf(office);
    const kept = lead && next.staff[lead.id];
    if (!lead || run.staff[lead.id]?.status !== "working" || run.permissions.length || run.awaiting.length ||
        run.reports.length || run.approval || run.pending?.length || run.waitingFiles || run.staff[lead.id]?.planning)
      delete next.continuation;
    const resumable = !!kept?.cliSessionId && sameSession(kept.sessionKey, agentSessionKey(office, lead!));
    if (kept?.cliSessionId && !resumable) next.staff = { ...next.staff, [lead!.id]: { ...kept, cliSessionId: null } };
    // 閉じていた間は働いていない。時計は足さずに止める
    next.usage = { ...next.usage, activeSince: null };
    next.log = [
      ...next.log,
      {
        id: uid("m", Date.now()),
        kind: "system",
        staffId: null,
        text: officeT(resumable ? "engine.restarted" : "engine.restartedFresh", opts.locale ?? "ja"),
        at: Date.now(),
      },
    ];
  }
  if (opts.afterRestart && next.routineResults?.length) next.routineResults = recoverResults(next);
  // 開き直す前に渡していた答え（番の記録は消えた）は、届いたか分からない。送り直さずに残す
  // 受け付けを使っていない会話の開き直しは仕事を閉じる：その仕事の「届いたか分からない」答えは、次の仕事へ送り直さない
  const reopened = opts.afterRestart ? markUnknown(next, Date.now(), opts.locale ?? "ja") : next;
  return viewAsks(opts.afterRestart && !numbered(reopened) ? endLooseAsks(reopened) : reopened);
}

/** そのAIが、利用者の確認か返事を待っているか。 */
function waitsForBoss(run: OfficeRun, staffId: string): boolean {
  return !!run.asks?.some((a) => a.state === "shown" && a.staffId === staffId);
}

/** 依頼を受ける AI（印の付いた人。いなければ名簿の先頭の人が務める） */
export function leadOf(office: Office): Staff | null {
  return office.staff.find((s) => s.lead) ?? office.staff[0] ?? null;
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

function openClock(u: OfficeRun["usage"], at: number): OfficeRun["usage"] {
  return u.activeSince === null ? { ...u, startedAt: u.startedAt ?? at, activeSince: at } : u;
}

function closeClock(u: OfficeRun["usage"], at: number): OfficeRun["usage"] {
  return u.activeSince === null ? u : { ...u, activeMs: u.activeMs + Math.max(0, at - u.activeSince), activeSince: null };
}

/** いまの「動いた時間」（動いている間も進む）。 */
export function activeMsOf(u: OfficeRun["usage"], now: number): number {
  return u.activeMs + (u.activeSince === null ? 0 : Math.max(0, now - u.activeSince));
}

function setStaff(run: OfficeRun, id: string, patch: Partial<StaffRuntime>): OfficeRun {
  const cur = run.staff[id] ?? emptyStaffRuntime();
  return { ...run, staff: { ...run.staff, [id]: { ...cur, ...patch,
    ...(patch.started === false && { providerTasks: undefined, steerTurn: undefined }) } } };
}

/** 返事をもらえないまま終わった新しい会話をやめ、前の会話に戻す（元の AI に戻せば続きから話せる）。巻き戻しなどで印が変わっていれば、控えを捨てるだけ。 */
function undoFresh(run: OfficeRun, id: string): OfficeRun {
  const rt = run.staff[id];
  if (!rt?.before) return run;
  const { key, ...before } = rt.before;
  // 無い項目は保存で消える。新しい会話の値が残らないよう、先に空にしてから戻す。
  const empty = { onThisPc: undefined, sessionKey: undefined, cliPlace: undefined, context: undefined, latestInput: undefined, contextSize: undefined };
  return setStaff(run, id, { ...(sameSession(rt.sessionKey, key) ? { ...empty, ...before, started: false } : {}), before: undefined });
}

function pushLog(run: OfficeRun, m: Omit<OfficeRun["log"][number], "id">): OfficeRun {
  return { ...run, log: trimMoved(run.officeId, [...run.log, { ...m, id: uid("m", m.at) }]) };
}

/** この返事の行の前に入れる（「直前の返事」を使う機能・目標の完了の判定が、返事を指したままになる） */
function pushLogBeforeReply(run: OfficeRun, who: Staff, m: Omit<OfficeRun["log"][number], "id">): OfficeRun {
  const i = run.log.findLastIndex((x) => x.kind === "lead" && x.staffId === who.id && x.at === m.at);
  if (i < 0) return pushLog(run, m);
  return { ...run, log: trimMoved(run.officeId, [...run.log.slice(0, i), { ...m, id: uid("m", m.at) }, ...run.log.slice(i)]) };
}

/** AIの会話に残す行の上限（端末の保存の大きさを抑える） */
export const MAX_THREAD_LINES = 100;
export const MAX_THREAD_TEXT = 4000;

/** 進捗が続いても、操作に必要な依頼の行を直近の履歴と一緒に残す。 */
export function recentThread(lines: ThreadLine[]): ThreadLine[] {
  if (lines.length <= MAX_THREAD_LINES) return lines;
  const last = lines.findLast(line => line.role === "in" || line.role === "direct");
  const tail = lines.slice(-MAX_THREAD_LINES);
  if (last?.role === "in" && last.delegation && !tail.includes(last)) tail[0] = last;
  return tail;
}

/** 1回の返事に付ける道具の数の上限 */
export const MAX_WORK_TOOLS = 30;

/** 短く表示した後では鍵の先頭だけが残ることがあるので、先に入力を検査する。 */
function workLabel(b: ToolUseBlock, locale: Locale) {
  const full = JSON.stringify([b.toolName,b.input]);
  return shareable(full) ? describeOfficeTool(b.toolName, b.input, locale) || b.toolName : officeT("work.privateTool", locale);
}

/** この回にした作業（道具を使っていなければ付けない） */
function turnWork(rt: StaffRuntime, at: number, locale: Locale): TurnWork | undefined {
  const tools = toolBlocks(rt)
    .map((b) => ({ text: workLabel(b,locale), error: b.isError === true }));
  if (tools.length === 0) return undefined;
  const failures = tools.filter((x) => x.error).length;
  // 保存枠を超えるときは失敗を優先し、残した明細は元の順番にする。
  let successes = Math.max(0, MAX_WORK_TOOLS - failures);
  const kept = tools.filter((x) => x.error || successes-- > 0).slice(0, MAX_WORK_TOOLS);
  return { ms: Math.max(0, at - (rt.turnAt ?? at)), tools: kept, total: tools.length, failures, details: workDetails(Object.values(rt.tools)) };
}

/** 会話の1行に入れる本文（長すぎる分は切る） */
function threadText(text: string): string {
  return text.length > MAX_THREAD_TEXT ? `${text.slice(0, MAX_THREAD_TEXT)}…` : text;
}

function pushThread(office: Office, run: OfficeRun, member: Staff, role: ThreadLine["role"], text: string, at: number, fromLead?: Staff, stopped?: boolean, details?: WorkDetails): OfficeRun {
  const staffId = member.id;
  const body = threadText(text);
  if (!body.trim()) return run;
  if ((role === "direct" || role === "in") && run.staff[staffId]?.placement?.mode !== "pinned") {
    run = setStaff(run, staffId, { placement: undefined });
  }
  const threads = run.threads ?? {};
  const list = recentThread([...(threads[staffId] ?? []), { id: uid("t", at), role, text: body, at, agent: agentStamp(office, member),
    ...(containsManual(office,text) ? {privateQuote:true as const} : {}),
    ...(role === "tool" && details ? { details } : {}),
    ...(role === "in" && fromLead ? { sender: agentStamp(office, fromLead) } : {}), ...(stopped ? { stopped: true as const } : {}) }]);
  return { ...run, threads: { ...threads, [staffId]: list } };
}

/** 前の版（0.9.3 まで）が保存した、会話の続きの印。 */
const oldSessionKey = (office: Office, s: Staff) => `${s.provider}|${office.workspace ?? ""}`;

/** 始める前の知らせ（前の話を知らない・PC の外へ送る）を、会話に1行残す。返事が無いまま始め直しても、同じ行を重ねない。 */
function noteStart(office: Office, run: OfficeRun, who: Staff, at: number, text: string): OfficeRun {
  const log = who.lead ? run.log.map((m) => [m.kind === "lead", m.text] as const)
    : (run.threads?.[who.id] ?? []).map((m) => [m.role === "out", m.text] as const);
  for (const [replied, line] of log.reverse()) {
    if (replied) break;
    if (line === text) return run;
  }
  run = pushLog(run, { kind: "system", staffId: null, text, at });
  // 担当に直接頼んだ人は、担当の会話だけを見ている。
  return who.lead ? run : pushThread(office, run, who, "system", text, at);
}

function pushNotice(office: Office, run: OfficeRun, staffId: string | null, text: string, at: number, author?: Staff): OfficeRun {
  const source = author ?? office.staff.find((s) => s.id === staffId);
  const agent = source && agentStamp(office, source);
  return { ...run, notices: [{ id: uid("n", at), staffId, agent, text, at }, ...run.notices].slice(0, MAX_NOTICES) };
}

export function toolBlocks(rt: Pick<StaffRuntime, "tools">): ToolUseBlock[] {
  return Object.entries(rt.tools).map(([id, t]) => ({
    kind: "tool_use" as const,
    toolUseId: id,
    toolName: t.name,
    input: t.input,
    status: t.error ? ("errored" as const) : t.done ? ("completed" as const) : ("pending" as const),
    isError: t.error,
    result: t.result,
  }));
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : ""))
      .join("\n");
  }
  return "";
}

/** 「〜しています」を、まだしていない言い方にする（後ろに（コマンド）が付く文も）。 */
export function beforeDoing(doing: string): string {
  const will: Record<string, string> = { 使っ: "使お", 読ん: "読も", 書い: "書こ", 直し: "直そ", 探し: "探そ", 作っ: "作ろ", 送っ: "送ろ", 行っ: "行お" };
  return doing.replace(/(使っ|読ん|書い|直し|探し|作っ|送っ|行っ|し)?[てで]います(（[^]*）)?$/,
    (_, verb: string | undefined, tail = "") => (verb === "し" ? "しよ" : verb ? will[verb] : "よ") + "うとしています" + tail);
}

/**
 * 道具の許可を求められたとき、何をしようとしているかを人の言葉にする。
 * text＝1行目に何をするか、2行目から道具に渡す中身（max 字まで）。cut＝長すぎて出せなかった字数（0 なら全部出ている。中身が届いていないとき＝input が null は、0 にしない）。
 */
function describeAsk(toolName: string, input: Record<string, unknown> | null, locale: Locale, max?: number): { text: string; cut: number } {
  if (asksToLeave(toolName)) return { text: leaveText(locale, toolName, input), cut: 0 };
  const doing = describeOfficeTool(toolName, input ?? {}, locale);
  // 道具に渡す中身は、コマンドに限らず全部出す（書き込む中身・送り先を隠したまま許可させない）。
  // 大量の空行や見えない文字は目に見える印に置き換え、長すぎて切ったときは切ったと書く（lib/office/ask-text.ts）
  const detail = input ? askDetail(input, locale, max) : { text: officeT("engine.askMissing", locale), cut: 1 };
  const action = locale === "en" ? officeT("engine.askTool", locale, { action: doing })
    : beforeDoing(doing);
  return { text: detail.text ? `${action}\n${detail.text}` : action, cut: detail.cut };
}

/** 通知の本文に全部入りきるか（切られた中身がある・入りきらない説明には、通知から直接「許可する」を出さない）。 */
function fitsNotification(ask: { text: string; cut: number }): boolean {
  return ask.cut === 0 && clip(ask.text, NOTIFY_BODY) === ask.text.replace(/\s+/g, " ").trim();
}

/** 自動で通した許可を記録に残す（text は呼び出し側で長さを決めた物。ここでは切らない＝切った字数を数え間違えない）。 */
function pushAutoLog(office: Office, run: OfficeRun, staffId: string, text: string, at: number): OfficeRun {
  const s = office.staff.find((m) => m.id === staffId);
  return { ...run, autoLog: [{ id: uid("g", at), staffId, text, at, agent: s && agentStamp(office, s) }, ...(run.autoLog ?? [])].slice(0, MAX_AUTO_LOG) };
}

/** 自動で進めた回数が上限に届いたことを、質問・確認それぞれ1つの仕事で1回だけ記録に残す（届いた回に、数を上限の1つ上へ進めて印にする）。 */
function noteAutoLimit(run: OfficeRun, key: "autoAnswers" | "autoApprovals", max: number, at: number, locale: Locale): OfficeRun {
  if ((run[key] ?? 0) !== max) return run;
  return pushLog({ ...run, [key]: max + 1 }, { kind: "system", staffId: null, text: officeT("engine.autoLimit", locale), at });
}

/** 確認を待たずに OK にしたとき、記録に残す中身（題だけでなく、書かれていた内容と見せるはずだったファイルも）。 */
function approvalDetail(body: string, file: string | null, locale: Locale): string {
  const parts: string[] = [];
  if (body.trim()) parts.push(officeT("engine.autoApprovedBody", locale, { body: body.trim().slice(0, 1200) }));
  if (file) parts.push(officeT("engine.autoApprovedFile", locale, { file }));
  return parts.length > 0 ? `\n${parts.join("\n")}` : "";
}

/** 全員が手を止めたか（利用者の番か）を見て busy と時計を合わせる。 */
function settle(run: OfficeRun, at: number): OfficeRun {
  const anyWorking = Object.values(run.staff).some((s) => s.status === "working");
  if (anyWorking) return run.busy ? run : { ...run, busy: true, usage: openClock(run.usage, at) };
  return { ...run, busy: false, usage: closeClock(run.usage, at) };
}

export interface StepResult {
  budgetStop?: boolean;
  run: OfficeRun;
  effects: OfficeEffect[];
}

/** 失敗で終わった返事の印（AI の種類ごとに書き方が違う） */
const FAILED_RESULT = /error|fail|cancel|interrupt/i;

/** 失敗で終わったか。利用者が許可を断ったために AI が手を止めたのは、失敗ではない。 */
export function failedResult(run: OfficeRun, staffId: string, subtype: string | undefined): boolean {
  return FAILED_RESULT.test(subtype ?? "") && !(subtype === "interrupted" && run.staff[staffId]?.denied);
}

function resultError(subtype: string, locale: Locale) {
  switch (subtype) {
    case "gemini_stream_error": return officeT("engine.geminiStream", locale);
    case "gemini_run_error": return officeT("engine.geminiRun", locale);
    case "gemini_empty_error": return officeT("engine.geminiEmpty", locale);
    case "gemini_io_error": return officeT("engine.geminiIo", locale);
    default: return agentFailure(subtype, locale) ?? officeT("engine.resultError", locale, { detail: clip(subtype, 60) });
  }
}

// 許可待ちで AI が終了した場合も、もう答えられない許可を残さない。過去の結果通知は無視する。
function acceptsResult(run: OfficeRun, staffId: string, subtype: string) {
  const state = run.staff[staffId]?.status;
  return state === "working" || (state === "waiting" && FAILED_RESULT.test(subtype) &&
    run.permissions.some((p) => p.staffId === staffId));
}

export function interruptsJob(input: OfficeInput, run: OfficeRun) {
  return input.t === "suspend" || input.t === "stop" || input.t === "start_failed" ||
    (input.t === "agent" && (input.ev.kind === "error" ||
      (input.ev.kind === "result" && FAILED_RESULT.test(input.ev.subtype) && acceptsResult(run, input.staffId, input.ev.subtype))));
}

/** その会社の、自動で進める度合い（古い保存の autoMode: true は「完全自動」として読む）。 */
export function autoLevelOf(office: Office): AutoLevel {
  if (office.autoLevel === "ask" || office.autoLevel === "tools" || office.autoLevel === "full") return office.autoLevel;
  return office.autoLevel === undefined && office.autoMode === true ? "full" : "ask";
}

/** 設定の切り替えと新しい許可要求の両方で、必ず人が判断する操作を同じように区別する。 */
function manualPermission(run: OfficeRun, who: Staff | undefined, requestId: string) {
  return !who || run.staff[who.id]?.planning || taskNeedsApproval(run, who.id) ||
    ["pi","muse","fx","antigravity"].includes(who.provider) ||
    (who.provider === "qwen" && requestId.startsWith("acp-plan-perm-")) ||
    (who.provider === "codex" && requestId.startsWith("codex.")) ||
    requestId.startsWith("send-outside-perm-");
}

/** 自動で進める設定のとき、1つの仕事で質問に自動で返す回数の上限（同じ質問の繰り返しで回り続けないように。超えたら利用者に聞く） */
export const MAX_AUTO_ANSWERS = 8;
/** 自動で進める設定のとき、1つの仕事で確認を待たずに OK にする回数の上限（確認→OK→また確認…で回り続けないように） */
export const MAX_AUTO_APPROVALS = 8;

const AUTO_OK = (title: string) => `【利用者から】「${title}」は OK です（利用者は「完全自動」の設定にしています。中身はあとで見ます）。\n続きを進めてください。`;
const AUTO_ANSWER = "【利用者から】いまは「完全自動」の設定で、質問にすぐ答えられません。あなたのおすすめの案で進めてください。あとで戻せるやり方を選び、決めたことと理由を報告に書いてください。外への公開・送信・支払い・消す操作だけは、進めずに報告に「利用者の判断待ち」と書いてください。";

/** 依頼を受ける AIが、新しい指示を受け取れる状態か（作業中・報告待ち・確認待ち・許可待ちの間は受け取らない）。 */
export function leadFree(run: OfficeRun, leadId: string): boolean {
  return run.staff[leadId]?.status !== "working" && run.awaiting.length === 0 && !bossBlocks(run) && !run.permissions.some((p) => p.staffId === leadId);
}

/**
 * ほかの AI の報告を待つ間に、新しい指示を別の仕事として取りまとめ役へ渡せるか。
 * 取りまとめ役の番が終わっている（道具の呼び出し中・許可待ち・確認や質問で利用者を待っている間は渡さない）ときだけ。
 * 同じ会話の AI に2本の依頼を同時に送らない。開いている仕事の数の上限を超えたら、今までどおり預かる。
 */
export function canStartParallelJob(run: OfficeRun, office: Office): boolean {
  return !!run.parallel && leadCanTake(run, office) &&
    currentAwaiting(run).length + (run.jobs?.filter(isActive).length ?? 0) > 0 && openJobCount(run) < MAX_OPEN_JOBS &&
    // 報告がそろっていま渡せる仕事があれば、先にそれを渡す（新しい仕事で追い越さない）
    !readyToDeliver(run);
}

/** 取りまとめ役の番が終わっていて、ほかの AI の報告待ちのほかに渡せない理由が無いか。 */
function leadCanTake(run: OfficeRun, office: Office): boolean {
  const lead = leadOf(office);
  const rt = lead && run.staff[lead.id];
  if (!lead || !rt || !knownAgent(lead.provider)) return false;
  return rt.status !== "working" && !rt.planning && !rt.compaction &&
    !bossBlocks(run) && !run.permissions.some((p) => p.staffId === lead.id) &&
    !run.checkingRecipient && !run.unsentNote && !run.limitWait && !run.usage.budgetStopped && !run.waitingFiles &&
    !(run.localGoal && run.usage.forGoal) && !run.deviceMove && !needsFileCheck(run);
}

/** AIへの直接の依頼も、報告は依頼を受ける AIに返す。別の仕事や確認を上書きしない。 */
export function canDirect(run: OfficeRun, office: Office, staffId: string): boolean {
  const lead = leadOf(office);
  return !needsFileCheck(run) && !!office.workspace && !!lead && knownAgent(lead.provider) && staffId !== lead.id && office.staff.some((s) => s.id === staffId && knownAgent(s.provider))
    && run.officeId === office.id && !run.busy && !run.awaiting.length && !run.pending?.length && !run.stopping?.includes(staffId)
    && !waitingForBoss(run) && Object.values(run.staff).every((rt) => rt.status !== "working" && rt.status !== "waiting")
    // まだ取りまとめ役に渡していない報告（いまの仕事と動いている仕事の報告。受け取ったか分からず預かっている報告を含む）がある間は、
    // 直接の依頼を受けない（取りまとめ役に話しかけると、その報告を渡して空になる）。
    // 止めた仕事に残した報告は数えない（並行受付がオフだと候補に出ず、渡されないまま直接の依頼をずっと止めるため。依頼のときも消さずに残す）
    && !undelivered(run).length;
}

/** いま指示を受け取れるか（すぐ渡せる、または預かれる）。受け取れないときは、送り手の側で持っていてもらう。 */
export function canTakeInstruction(run: OfficeRun, office: Office): boolean {
  if (run.deviceMove) return false;
  const lead = leadOf(office);
  if (!lead || !knownAgent(lead.provider) || needsFileCheck(run) || run.staff[lead.id]?.planning || run.staff[lead.id]?.compaction) return false;
  const full = (run.pending?.length ?? 0) + (run.pausedRequests?.length ?? 0) >= MAX_PENDING;
  // 止まった仕事への質問が開いていて、答えを止めた指示に残せないときは受け取らない（入力欄の文を残してもらう）
  if (full && orphanedQuestionOpen(run)) return false;
  return leadFree(run, lead.id) || (run.pending?.length ?? 0) + (run.pausedRequests?.length ?? 0) < MAX_PENDING;
}

/** 作業中のターンを横取りせず、本人が開いている接続でだけ会話を短くする。 */
export function canCompact(run: OfficeRun, office: Office) {
  const lead=leadOf(office), rt=lead && run.staff[lead.id];
  return !!lead && (lead.provider==="claude" || lead.provider==="codex") && !!office.workspace &&
    !!rt?.started && !hasProviderWork(rt) && !!rt.cliSessionId && !!rt.sessionKey && (rt.status==="idle" || rt.status==="done") &&
    office.id===run.officeId && autoLevelOf(office)==="ask" && !run.busy && !run.interruption &&
    canTakeInstruction(run,office) && !waitingForBoss(run) && !run.awaiting.length && !run.reports.length &&
    !run.pending?.length && !run.waitingFiles && !run.limitWait && !run.checkingRecipient && !run.usage.budgetStopped;
}

export function canPlan(run: OfficeRun, office: Office) {
  const lead = leadOf(office);
  return !!office.workspace && lead?.provider === "claude" && office.id === run.officeId && !run.busy &&
    canTakeInstruction(run, office) && !run.approval && !run.permissions.length && !run.awaiting.length &&
    !run.pending?.length && !run.limitWait && !run.checkingRecipient && !run.usage.budgetStopped &&
    !run.log.some((entry) => entry.kind === "question" && !entry.answered);
}

/** 前の仕事の印（完了・付箋）を片づけ、使った量を数え直す。 */
/** closeAnswers＝番号の無い前の仕事の「届いたか分からない」答えを閉じる（同じゴールの再開では閉じない） */
export function beginFreshJob(run: OfficeRun, closeAnswers = true): OfficeRun {
  const staff: Record<string, StaffRuntime> = {};
  for (const [id, s] of Object.entries(run.staff)) {
    staff[id] = { ...s, context: undefined, latestInput: undefined, status: "idle", bubble: null, task: null, turns: 0, inputTokens: 0, outputTokens: 0, unsplitTokens: undefined };
  }
  const next: OfficeRun = { ...run, staff, checkingRecipient: undefined, autoAnswers: 0, autoApprovals: 0, usage: { leadTurns: 0, staffTurns: 0, inputTokens: 0, outputTokens: 0, startedAt: null, activeMs: 0, activeSince: null } };
  // 新しい仕事は新しい番号で数える（前の仕事と RUNner の記録を同じにしない）
  delete next.jobId;
  delete next.jobAt;
  // 番号の無い前の仕事の「届いたか分からない」答えは、新しい仕事（定期実行・完了後の指示など）へ送り直さない
  // （番号の無い答えは仕事の番号で区別できないため、前の仕事を閉じた印 ended を付ける）
  const closed = closeAnswers ? endLooseAsks(next) : next;
  // 番号の無い前の仕事で止めた依頼の「頼み直さない」記録は、新しい仕事に持ち込まない（あとで新しい仕事の番号を付けない）
  if (next.heldDispatch?.some((h) => h.job === undefined)) {
    const held = next.heldDispatch.filter((h) => h.job !== undefined);
    if (held.length) closed.heldDispatch = held; else delete closed.heldDispatch;
  }
  return closed;
}

export const BOSS_PREFIX = "【利用者から】\n";
const USER_MARK = "【利用者から】";

/** 仕事の題に残す長さ（RUNner の題の上限と同じ） */
const TITLE_MAX = 200;

/** 仕事の題は最初の指示。途中の相談や返事では変えない（新しい仕事を数え直すと消える）。 */
/**
 * 0.10.3 までの保存には、直接の依頼の文から付けた題の印（titleDirect）が無い。残っている直接の依頼の控えから同じ題が作れるなら、印を補う
 * （取りまとめ役に渡す候補・知らせに、担当が受け取る前の依頼の文を出さない）。控えが無い題は補わない
 * （控えはもう担当の報告と一緒に渡った＝取りまとめ役が読んだ依頼か、取りまとめ役に話した指示から付けた題）。
 */
/**
 * 0.10.4 までの保存の直接の依頼の控えには宛先が無い。控えの見出しの担当名が今の担当1人とだけ合うなら、その担当を宛先にする
 * （合わない・2人以上と合う控えは宛先が分からないまま残し、取りまとめ役へは渡さない）。
 * 取りまとめ役に渡している番の記録（LeadTurn.delivered・turnPlan.delivered）の控えも同じに補う（開き直しで未配信へ戻すときに宛先を失わない）。
 * アプリの知らせ（failed）は控えではないので触らない。
 */
function bindLegacyNotes(run: OfficeRun, office: Office): OfficeRun {
  const loose = (r: OfficeReport) => r.staffId === NOTE && !r.directTo && !r.failed;
  if (!run.reports.some(loose) && !run.leadTurn?.delivered?.some(loose) && !run.turnPlan?.delivered?.some(loose)) return run;
  const bind = (list: OfficeReport[]) => list.map((r) => {
    if (!loose(r)) return r;
    const name = /^【利用者から(.+)への直接の依頼】/.exec(r.text)?.[1];
    const hit = name ? office.staff.filter((s) => !s.lead && agentName(office, s) === name) : [];
    return hit.length === 1 ? { ...r, directTo: hit[0].id } : r;
  });
  return { ...run, reports: bind(run.reports),
    ...(run.leadTurn?.delivered ? { leadTurn: { ...run.leadTurn, delivered: bind(run.leadTurn.delivered) } } : {}),
    ...(run.turnPlan?.delivered ? { turnPlan: { ...run.turnPlan, delivered: bind(run.turnPlan.delivered) } } : {}) };
}

function markDirectTitles(run: OfficeRun): OfficeRun {
  const said = (r: OfficeReport) => r.staffId === NOTE && !r.failed ? r.text.slice(r.text.indexOf("\n") + 1).replace(/\s+/g, " ").trim().slice(0, TITLE_MAX) : "";
  const from = (title: string | undefined, job?: string) => !!title && run.reports.some((r) => (job ? r.job === job : !r.job) && said(r) === title);
  let next = run;
  if (!run.usage.titleDirect && from(run.usage.title)) next = { ...next, usage: { ...next.usage, titleDirect: true } };
  if (run.jobs?.some((j) => !j.titleDirect && from(j.title, j.id))) {
    next = { ...next, jobs: run.jobs.map((j) => !j.titleDirect && from(j.title, j.id) ? { ...j, titleDirect: true as const } : j) };
  }
  return next;
}

function titleJob(run: OfficeRun, text: string): OfficeRun {
  const title = titleWords(text).slice(0, TITLE_MAX);
  if (run.usage.title || !title) return run;
  // 切る前の全体で確かめた結果を残す（預かった指示は、終わるときに会話の記録から拾えないため）
  return { ...run, usage: { ...run.usage, title, titlePrivate: secretTitle(text) } };
}

/** 題を RUNner に出さないか。この版で決めた題は、決めたときの結果だけを使う（あとから来た発言で判定し直さない）。
 *  0.10.2 までの保存は結果を持たない。題は「空白を詰めた指示の先頭 TITLE_MAX 字」（前の版も同じ式）なので、
 *  それより短い題は指示の全体そのもの（題そのものを確かめれば足りる）。上限の長さの題だけ、題で始まる指示を
 *  全部見て、1つでも鍵らしい文字があるか、1つも見つからなければ出さない。 */
function titleRisky(run: OfficeRun): boolean {
  if (run.usage.titlePrivate !== undefined) return run.usage.titlePrivate;
  const title = run.usage.title ?? "";
  if (title.length < TITLE_MAX) return false;
  const asked = (text: string) => text.startsWith(BOSS_PREFIX) ? text.slice(BOSS_PREFIX.length) : text;
  const sources = run.log.filter((m) => m.kind === "boss" && asked(m.text).replace(/\s+/g, " ").trim().startsWith(title));
  return sources.length === 0 || sources.some((m) => secretTitle(asked(m.text)));
}

/** 契約を切り替えた後で、先に預かった依頼を次の仕事や質問への答えに混ぜない。 */
export function holdForAuthChange(run: OfficeRun, office: Office, at: number, locale: Locale): OfficeRun {
  const held = pausePending(run, office, at, locale);
  return held === run ? run : pushLog(held, { kind: "system", staffId: null, at,
    text: officeT("agent.billingChanged", locale) });
}

/** 本人の未送信の文だけを止めたまま残す。手動で1件選ぶまで次の依頼に混ぜない。 */
function pausePending(run: OfficeRun, office: Office, at: number, locale: Locale): OfficeRun {
  if (run.waitingFiles?.state === "queued") run = { ...run, waitingFiles: reselectFiles(run.waitingFiles) };
  const pending = run.pending ?? [];
  if (pending.length === 0) return run;
  const pausedRequests = [...run.pausedRequests ?? []];
  const target = run.pendingTarget ?? requestTarget(office);
  const notSent = [];
  const initial = pausedRequests.length;
  for (const line of pending) {
    const text = line.startsWith(BOSS_PREFIX) ? line.slice(BOSS_PREFIX.length) : undefined;
    if (resumableText(text) && pausedRequests.length < MAX_PENDING) pausedRequests.push({text, at, target});
    else notSent.push("・" + (shareable(text ?? line) ? clip(text ?? line, 80) : officeT("queue.private", locale)));
  }
  run = { ...dropQueued(run), pending: [], pendingTarget: undefined, pausedRequests: pausedRequests.length ? pausedRequests : undefined };
  if (notSent.length) run = pushLog(run, {kind:"system",staffId:null,at,
    text:officeT("engine.pendingDropped", locale, {list:notSent.join("\n")})});
  if (pausedRequests.length === initial) return run;
  const summary = pausedRequests.slice(initial).map(item => "・" + clip(item.text, 80)).join("\n");
  return pushLog(run, {kind:"system",staffId:null,at,
    text:officeT("queue.pausedNotice",locale,{n:pausedRequests.length-initial})+"\n"+summary});
}

/** 許可の返事を待ったまま止めた道具を除く。まだ動いていないので、した作業として残さない。 */
function withoutAsked(run: OfficeRun, staffId: string, rt: StaffRuntime, locale: Locale): StaffRuntime {
  const asks = run.permissions.filter((p) => p.staffId === staffId).map((p) => p.text);
  if (!asks.length) return rt;
  const tools = { ...rt.tools };
  for (const [id, tool] of Object.entries(tools).reverse()) {
    const at = tool.done ? -1 : asks.indexOf(describeAsk(tool.name, tool.input, locale).text);
    if (at < 0) continue;
    asks.splice(at, 1);
    delete tools[id];
  }
  return { ...rt, tools };
}

/** 担当がこの番で使った道具を、担当の会話に1行で残す。 */
function pushTools(run: OfficeRun, office: Office, who: Staff, rt: StaffRuntime, at: number, locale: Locale): OfficeRun {
  const used = toolBlocks(rt).map((b) => workLabel(b,locale));
  return used.length ? pushThread(office, run, who, "tool", used.join("\n"), at, undefined, undefined, workDetails(Object.values(rt.tools))) : run;
}

/** 返事の途中で止める人の、そこまでの文と道具の記録を残す。文に書かれた合図は実行しない。stopped＝人が止めた（途中だと分かる印を付ける）。 */
function keepUnfinished(run: OfficeRun, office: Office, staff: Staff, rt: StaffRuntime, at: number, locale: Locale, stopped = false): OfficeRun {
  if (!staff.lead) {
    const next = pushTools(run, office, staff, withoutAsked(run, staff.id, rt, locale), at, locale);
    if (rt.draft.trim()) return pushThread(office, next, staff, "out", rt.draft, at, undefined, stopped);
    // 文が無いと、止めたのか返事が来なかったのか分からない。
    return stopped && next !== run ? pushThread(office, next, staff, "system", officeT("work.stopped", locale), at) : next;
  }
  const plain = unfinishedPlain(rt.draft);
  const work = turnWork(stopped ? withoutAsked(run, staff.id, rt, locale) : rt, at, locale);
  if (!plain && !work) return run;
  return pushLog(run, { kind: "lead", agent: agentStamp(office, staff), staffId: staff.id, at, work,
    text: plain || officeT("engine.workRecord", locale), workOnly: !plain, ...(stopped ? { stopped: true as const } : {}) });
}

function stopAtBudget(run: OfficeRun, office: Office, input: Extract<OfficeInput, { t: "agent" }>, locale: Locale, keep?: Retention): StepResult {
  // 止める直前の文章と途中の使用量を残す。文章に含まれる委任や完了の合図は実行しない。
  const at = input.at;
  for (const staff of office.staff) {
    const rt = run.staff[staff.id];
    if (!rt || (rt.status !== "working" && rt.status !== "waiting")) continue;
    const final = input.ev.kind === "result" && input.staffId === staff.id;
    const failed = final && input.ev.kind === "result" && failedResult(run, staff.id, input.ev.subtype);
    if (final && !failed) {
      run = recordFinishedTurn(run, office, staff, rt, at, locale).run;
    }
    if (!final) run = interruptedUsage(run, staff, rt, at, keep);
    run = keepUnfinished(run, office, staff, rt, at, locale);
    if (!staff.lead) {
      // 失敗と同時に予算に達しても、依頼を受ける AIは動かさず担当の記録に両方の理由を残す。
      const reason = failed && input.ev.kind === "result" ? resultError(input.ev.subtype, locale) + "\n" : "";
      run = pushThread(office, run, staff, "system", reason + officeT("assign.budget", locale), at);
    }
  }
  const stopped = step(run, office, { t: "stop", at, budget: true }, locale);
  return { ...stopped, budgetStop: true };
}

export function step(run0: OfficeRun, office: Office, input: OfficeInput, locale: Locale = "ja", tokenBudget?: number, keep?: Retention): StepResult {
  if (run0.deviceMove && input.t !== "suspend") return { run: run0, effects: [] };
  if (input.t === "boss" && input.continueWork && (input.continueWork !== run0.continuation ||
      input.text !== officeT("restart.request", locale) || input.attached || input.routine || input.resume ||
      input.filePoint || input.planning || !mayContinue(office, run0))) return {run:run0,effects:[]};
  if (input.t === "boss" && input.resume && (input.resume.text !== input.text || input.attached || input.planning ||
    input.routine || input.filePoint || !mayResumeRequest(office, run0, input.resume))) return {run:run0,effects:[]};
  // 独立した予約は前の依頼の残量を使わない。上限待ちからの続きだけは同じ仕事。
  if (needsFileCheck(run0) && (input.t === "inquiry" || input.t === "boss" || input.t === "direct")) {
    return { run: run0, effects: [] };
  }
  const scheduled = input.t === "boss" && input.routine && !input.routine.id.startsWith("limit.") &&
    input.text.trim() && !run0.busy && !run0.pending?.length && !pendingStaff(run0).length && !waitingForBoss(run0);
  const afterStop = run0.usage.budgetStopped && (
    ((input.t === "boss" || input.t === "inquiry") && input.text.trim()) ||
    (input.t === "direct" && input.text.trim() && canDirect(run0, office, input.staffId)));
  const other=run0.usage.forGoal && run0.localGoal?.status!=="active" && !run0.busy && !run0.awaiting.length &&
    !waitingForBoss(run0) && (input.t==="inquiry" || input.t==="boss" || input.t==="direct") && input.text.trim();
  // 定期実行は、報告を預かっている仕事に混ぜない（その仕事は止めて置き、定期実行は新しい仕事として進める）。
  // 預かりは、それまでの仕事（止めて置いた仕事）に移す。定期実行の新しい仕事の報告は渡す（会話全体の預かりで、定期実行が終わらなくならないように）
  if (scheduled && run0.holdDelivery) run0 = spreadHold(run0, input.at);
  if (scheduled || afterStop || other) run0 = beginFreshJob(run0);
  if (run0.reviewRoster && run0.reviewRoster !== rosterKey(office) && input.t !== "suspend") {
    return { run: separateReviews(run0, locale), effects: [] };
  }
  const at0 = "at" in input ? input.at : Date.now();
  // 前の版の確認・質問の記録を正本へ移す（一度だけ。元の仕事が分からないものは結び付けない）
  run0 = adoptLegacy(run0, office, at0, locale);
  const r = stepInner(run0, office, input, locale, tokenBudget, keep);
  // 返事が届いたときにも印を付ける。書きかけの断片では履歴全体を調べない。
  if (r.run.log !== run0.log) {
    const prior = new Set(run0.log);
    const log = r.run.log.map(row => row.kind!=="system" && !prior.has(row) && !row.privateQuote && containsManual(office,row.text)
      ? { ...row, privateQuote:true as const } : row);
    if (log.some((row,i)=>row!==r.run.log[i])) r.run = {...r.run,log};
  }
  // 最終結果は受信処理、予算での停止は stopAtBudget が計上する。手動停止による
  // 消去・同時に止めた仲間・通信の失敗で、まだ明細にない分だけをここで拾う。
  if (input.t === "suspend" || (input.t === "stop" && !input.budget) || input.t === "task_stop" || input.t === "job_cancel" ||
      input.t === "start_failed" || (input.t === "agent" && (input.ev.kind === "error" || input.ev.kind === "result"))) {
    for (const s of office.staff) {
      if (input.t === "agent" && input.ev.kind === "result" && input.staffId === s.id) continue;
      const previous = run0.staff[s.id], next = r.run.staff[s.id];
      if (previous && !next?.turnIn && !next?.turnOut)
        r.run = interruptedUsage(r.run, s, previous, input.at, keep);
    }
  }
  const pendingReview = !!r.run.asks?.some((a) => a.state === "held" || a.state === "shown" || a.state === "answered");
  const reviewRoster = pendingReview ? run0.reviewRoster ?? rosterKey(office) : undefined;
  if (r.run.reviewRoster !== reviewRoster) r.run = { ...r.run, reviewRoster };
  if (r.budgetStop && input.t === "agent") {
    // 同じ更新で返事を終えた取りまとめ役の番に渡した答えは、渡し終えている（このあとの停止で「届いたか分からない」にしない）
    const lead0 = leadOf(office);
    // 裏の処理を始めた返事の途中の結果（needsProviderResult）は、番の終わりではない（finishTurn に渡す前と同じ判定）。
    // 失敗・許可を断って止まった返事（interruptsJob）も終わりではない：知らせは戻し、答えは「届いたか分からない」にする
    const done = input.staffId === lead0?.id && input.ev.kind === "result" && !interruptsJob(input, run0) &&
      !(input.ev.subtype === "success" && needsProviderResult(run0.staff[input.staffId]));
    const answers = done ? r.run.leadTurn?.answers : undefined;
    let ended = answers?.length ? removeAsks(r.run, new Set(answers)) : r.run;
    // 返事を終えた番に添えた知らせも渡し終えている（このあとの停止で戻さない）
    if (done && ended.leadTurn?.jobNote) {
      const { jobNote: _n, ...turn } = ended.leadTurn;
      ended = { ...ended, leadTurn: turn };
    }
    return stopAtBudget(ended, office, input, locale, keep);
  }
  if (r.run.localGoal && r.run.usage.forGoal && "at" in input) {
    const paused=input.t==="stop" || input.t==="suspend";
    const denied=(input.t==="permission" && !input.allow && r.run!==run0) ||
      (input.t==="provider_answer" && !input.picks && r.run!==run0) || (input.t==="approve" && !input.ok && r.run!==run0);
    const failed=interruptsJob(input,run0) || denied || (input.t==="task_stop" && r.run!==run0);
    const limit=input.t==="agent" && input.ev.kind==="result" && failureKind(input.ev.subtype)==="limit";
    r.run=goalProgress(r.run,paused?"paused":failed?(limit?"usage_limited":"blocked"):"active",input.at);
  }
  const lead = leadOf(office);
  // 確認・質問を1件ずつ出す（止めた直後は、完全自動でも利用者の代わりに答えない）。
  // 定期の仕事の結果は、出した確認・質問（待ち）と、これから渡す答え（続き）を見てから決める
  if (lead) r.run = presentAsks(r.run, office, at0, r.effects, locale, input.t !== "stop" && input.t !== "suspend");
  if (lead && (run0.routineResults?.length || (input.t === "boss" && input.routine))) {
    const failed = (input.t === "start_failed" || input.t === "agent") &&
      input.staffId === lead.id && interruptsJob(input, run0);
    r.run = recordRoutineStep(run0, r.run, input, lead.id, failed, office.worktree?.branch ?? office.localBranch?.current);
  }
  // 止めて置いた仕事の報告がそろっていて、取りまとめ役の手が空いていれば、その仕事を1件だけ渡す。
  // 取りまとめ役の番が失敗した直後には渡さない（枠切れなどで同じ失敗を繰り返さない。次の報告か利用者の発言で渡す）
  const leadFailed = !!lead && input.t === "agent" && input.staffId === lead.id &&
    (input.ev.kind === "error" || (input.ev.kind === "result" && failedResult(run0, lead.id, input.ev.subtype)));
  if (lead && (r.run.jobs?.length || r.run.asks?.some((a) => a.state === "answered")) && !r.budgetStop && !leadFailed && "at" in input && input.t !== "stop" && input.t !== "suspend") {
    const extra: OfficeEffect[] = [];
    r.run = collectReports(r.run, office, input.at, extra, locale);
    if (extra.length) r.effects = [...r.effects, ...extra];
    if (extra.some((x) => x.t === "send")) r.run = settle(r.run, input.at);
  }
  // 添付を確認した一通に、前後で預かった別の指示を混ぜない。
  const barrier = r.run.waitingFiles?.state === "queued" ? r.run.waitingFiles : undefined;
  const allPending = r.run.pending ?? [];
  const ahead = barrier ? allPending.slice(0,barrier.before) : allPending;
  const pending = oneTurn(ahead);
  // 相談とその後ろを次の番に回したとき、そこにある「どの仕事かを選んでもらう」印も残す
  const laterTriage = pending.length < ahead.length && r.run.pendingTriage ? { pendingTriage: true as const } : {};
  // 預かっていた指示：依頼を受ける AIの返事が普通に終わって手が空いたら、まとめて渡す。
  // 失敗で止まった直後には渡さない（同じ返事の「失敗」の知らせが続けて届き、次の仕事まで止めてしまうため。次に指示を送ったとき一緒に渡す）
  // （AIの返事では渡さない。依頼を受ける AIが失敗で止まったあとに、まだ動いていたAIの返事が届くことがある）
  const turnEnded = (input.t === "agent" && input.ev.kind === "result" && input.staffId === lead?.id && !failedResult(run0, lead.id, input.ev.subtype)) || input.t === "sync";
  const leadRt = lead ? r.run.staff[lead.id] : undefined;
  // 番号の付いた会話では、ほかの仕事の確認・質問を待つ間（待ち）も渡す（その仕事だけが答えを待つ）
  // 受け取ったか分からない報告を預かっている間は、預かった指示だけを先に送らない（利用者が次に話しかけたとき、報告と一緒に渡す）
  // 数えるのは、預かりが渡すのを止めている報告（いまの仕事と動いている仕事の報告）。いまの仕事に報告が無くても止める
  const heldReports = !!r.run.holdDelivery && undelivered(r.run).some((x) => x.staffId !== NOTE);
  if (lead && leadRt && turnEnded && pending.length > 0 && !heldReports && leadFree(r.run, lead.id) &&
      (leadRt.status === "done" || leadRt.status === "idle" || (leadRt.status === "waiting" && numbered(r.run)))) {
    const at = "at" in input ? input.at : Date.now();
    const after = allPending.slice(pending.length);
    let run: OfficeRun = { ...r.run, pending: after, pendingTarget: after.length ? r.run.pendingTarget : undefined,
      ...(barrier && {waitingFiles:{...barrier,before:ahead.length-pending.length}}) };
    const waited = !!run.pendingTriage;
    if (leadRt.status === "done") {
      // 「完了」のあとの指示は、新しい仕事として数え直す
      run = beginFreshJob(run);
      const first = pending[0];
      const asked = first.startsWith(BOSS_PREFIX) ? first.slice(BOSS_PREFIX.length) : first;
      run = setStaff(run, lead.id, { task: clip(asked, 28) });
      if (asked !== first) run = titleJob(run, asked);
    }
    // 返事待ちの間に預かった指示は、どの仕事への指示かを取りまとめ役に選んでもらう
    if (waited) {
      if (leadRt.status === "done") { run = { ...run }; delete run.pendingTriage; }
      run = planChoices(run, pending[0], at);
    }
    run = setStaff(run, lead.id, { status: "working", bubble: officeT("engine.thinking", locale), ...clearTurn() });
    run = { ...run, ...laterTriage, busy: true, usage: openClock(run.usage, at) };
    r.run = run;
    r.effects = [...r.effects, { t: "send", staffId: lead.id, text: pending.join("\n\n") }];
  } else if (lead && leadRt && (turnEnded || (input.t === "agent" && input.ev.kind === "result" && !leadFailed)) &&
      r.run.staff[lead.id]?.status !== "working" && pending.length > 0 && !heldReports &&
      !barrier && canStartParallelJob(r.run, office) && "at" in input) {
    // ほかの AI の報告を待つ間に預かった指示：取りまとめ役の番が終わったら渡し、どの仕事への指示かを選んでもらう
    const after = allPending.slice(pending.length);
    let run: OfficeRun = { ...r.run, pending: after, pendingTarget: after.length ? r.run.pendingTarget : undefined };
    run = beginTriage(run, office, pending[0], input.at, locale);
    run = setStaff(run, lead.id, { status: "working", bubble: officeT("engine.thinking", locale), ...clearTurn() });
    run = { ...run, ...laterTriage, busy: true, usage: openClock(run.usage, input.at) };
    r.run = run;
    r.effects = [...r.effects, { t: "send", staffId: lead.id, text: pending.join("\n\n") }];
  }
  if (lead) {
    // 前の番で送らなかった依頼の知らせを添える番か（その依頼の続きを書くかもしれない）
    const owed = !!r.run.unsentNote || !!r.run.busyNote;
    const told = withLeadFacts(r.run, r.effects, office, lead, input.t === "boss" && !!input.routine, locale);
    r.run = told.run;
    r.effects = told.effects;
    r.run = stampLeadTurn(run0, r.run, r.effects, lead, "at" in input ? input.at : Date.now(), owed, told.jobNote);
  }
  // 直接の指示・予約・委任・預かった指示を同じ送信時点で記録する。
  for (const effect of r.effects) {
    if ((effect.t === "send" || effect.t === "permission") && "at" in input && r.run.staff[effect.staffId]) {
      r.run = setStaff(r.run, effect.staffId, { activityAt: input.at });
    }
    if (effect.t !== "send") continue;
    if (r.run.continuation) r.run = { ...r.run, continuation: undefined };
    if (r.run.usage.tokenBudget === undefined) {
      const limit = validBudget(tokenBudget) ? tokenBudget : 0;
      r.run = { ...r.run, usage: { ...r.run.usage, tokenBudget: limit } };
    }
    const staff = office.staff.find((s) => s.id === effect.staffId);
    if (staff) r.run = setStaff(r.run, staff.id, { turnSource: { provider: staff.provider, model: staff.model, ...(staff.cliProfile !== undefined && {cliProfile:staff.cliProfile}), ...(staff.modelChoice ? { modelChoice: staff.modelChoice } : {}) } });
  }
  if (r.run.continuation && ((!r.run.busy && !r.run.interruption) || input.t === "stop" || input.t === "suspend"))
    r.run = { ...r.run, continuation: undefined };
  // 渡した番の記録に無い「渡している途中」の答えは、届いたか分からない（送り直さない）。画面の写しを正本からそろえる
  r.run = markUnknown(r.run, at0, locale);
  // 番号の無い仕事を止めた（停止・会社の切り替え）：その仕事の「届いたか分からない」答えは、次の仕事へ送り直さない
  // （渡している途中だった答えは、ここで初めて「届いたか分からない」になるので、閉じる処理のあとにもう一度付ける）
  if ((input.t === "stop" || input.t === "suspend") && !numbered(r.run)) r.run = endLooseAsks(r.run);
  r.run = viewAsks(r.run);
  return r;
}

/**
 * 取りまとめ役へ送る番を、いまの仕事・版・事実の版・渡した報告に固定する（LeadTurn）。返事の合図は、
 * 終わったときに同じ仕事・同じ版のときだけ実行する。事実（報告・仕事の一覧）が変わったら事実の版を進める。
 */
function stampLeadTurn(run0: OfficeRun, run: OfficeRun, effects: OfficeEffect[], lead: Staff, at: number, owed: boolean, jobNote?: string): OfficeRun {
  if (run.reports !== run0.reports || run.jobs !== run0.jobs || run.jobId !== run0.jobId) {
    run = withReportIds({ ...run, ctx: (run.ctx ?? 0) + 1 }, at);
  }
  let plan = run.turnPlan;
  if (plan) { run = { ...run }; delete run.turnPlan; }
  const sent = effects.find((e): e is Extract<OfficeEffect, { t: "send" }> => e.t === "send" && e.staffId === lead.id);
  if (!sent) return run;
  // 返事待ちの間の受け付けを使う会話では、仕事に番号を付けておく（一覧から取り消せるように）。
  // 止めた仕事の記録があるときは、受け付けた時刻で分ける（RUNner の記録を前の仕事と同じにしない）
  // 番号を付けるときは、いま待っている担当・渡した報告（前の番と、この番）の依頼の記録にも同じ番号を付ける（取り消しの印が漏れないように）
  if (run.parallel && !run.jobId) {
    run = ensureJobId({ ...run, ...(plan ? { turnPlan: plan } : {}), jobAt: run.jobs?.length ? at : run.jobAt ?? run.usage.startedAt ?? at },
      at, () => uid("job", at));
    // 番号を付けた後の予定（後送りにも番号が付く）でこの番を記録する（番号の無い後送りを、失敗で戻したときに捨てない）
    plan = run.turnPlan ?? plan;
    if (plan) { run = { ...run }; delete run.turnPlan; }
  }
  const prior = new Set(run0.log.map((m) => m.id));
  const request = [...run.log].reverse().find((m) => m.kind === "boss" && !prior.has(m.id))?.id;
  const delivered = plan?.delivered ?? [];
  const turn: LeadTurn = { id: uid("lt", at), rev: run.jobRev ?? 0, ctx: run.ctx ?? 0, at,
    results: delivered.flatMap((r) => (r.id ? [r.id] : [])),
    ...(run.jobId ? { job: run.jobId } : {}),
    ...(currentAwaiting(run).length ? { staff: currentAwaiting(run) } : {}),
    ...(delivered.length ? { delivered } : {}),
    ...(plan?.answers?.length ? { answers: plan.answers } : {}),
    ...(request ? { request } : {}),
    ...(jobNote ? { jobNote } : {}),
    ...(plan?.choices?.length ? { choices: plan.choices,
      ...(plan.title ? { title: plan.title } : {}), ...(plan.titlePrivate !== undefined ? { titlePrivate: plan.titlePrivate } : {}) } : {}) };
  return linkInquiry({ ...run, leadTurn: turn }, turn, { text: sent.text, chat: sent.text.startsWith(BOSS_PREFIX) && !turn.answers?.length,
    follows: owed || !!plan?.follows, reports: delivered });
}

function stepInner(run0: OfficeRun, office: Office, input: OfficeInput, locale: Locale, tokenBudget?:number, keep?: Retention): StepResult {
  const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, locale, vars);
  const effects: OfficeEffect[] = [];
  const lead = leadOf(office);
  let run = run0;
  if (!lead) return { run, effects };

  /** 依頼を受ける AIに渡す。手が空いていなければ預かっておき、空いたときに渡す（返事の途中に割り込まない）。 */
  const sendOrHold = (text: string, at: number, triage = false, released = false) => {
    const held = run.pending ?? [];
    // 相談は、ほかの文と混ぜずに1件だけの番で渡す。利用者がいま会話に書いた文は、預かった相談より先に渡す
    // （失敗で止まったあとの「もう一度」は、止まった仕事への言葉。次のお客さんの相談のあとに渡すと、そのお客さんへの言葉になる）
    const inquiry = text.startsWith(INQUIRY_HEAD);
    const asks = held.findIndex((x) => x.startsWith(INQUIRY_HEAD));
    const now = inquiry ? oneTurn([...held, text]) : [...(asks < 0 ? held : held.slice(0, asks)), text];
    const later = inquiry ? [...held, text].slice(now.length) : held.slice(now.length - 1);
    const left = { pending: later, pendingTarget: later.length ? run.pendingTarget ?? requestTarget(office) : undefined };
    const said = now.join("\n\n");
    // 利用者の答え（確認・質問の番号付き）が渡す前に残っているときは、指示と混ぜない（答えは別の番で、その仕事へ渡す）
    const answersWait = () => !!run.asks?.some((a) => a.state === "answered");
    if (leadFree(run, lead.id)) {
      // 預かったままの指示があれば一緒に渡す（届いた順に）
      const waited = later.length > 0 && run.pendingTriage;
      run = { ...run, ...left };
      if (triage) run = planChoices(run, now[0], at);
      if (waited) run = { ...run, pendingTriage: true };
      // 取りまとめ役の番の失敗で戻した報告（受け取ったか分からない）が残っていれば、この指示と一緒に渡す
      // （渡さないまま、その仕事を完了にさせない）。相談には混ぜない
      if (!inquiry && !run.holdDelivery && currentReports(run).length && !currentAwaiting(run).length && !answersWait()) {
        const extra: OfficeEffect[] = [];
        run = collectReports(run, office, at, extra, locale);
        const sent = extra.find((e): e is Extract<OfficeEffect, { t: "send" }> => e.t === "send" && e.staffId === lead.id);
        effects.push(...extra.filter((e) => e !== sent));
        if (sent) return sendToLead(`${said}\n\n${sent.text}`, at);
      }
      return sendToLead(said, at);
    }
    if (triage && canStartParallelJob(run, office)) {
      // ほかの AI の報告を待つ間に届いた指示：すぐ渡し、どの仕事への指示かを取りまとめ役に選んでもらう
      const waited = later.length > 0 && run.pendingTriage;
      run = beginTriage({ ...run, ...left }, office, now[0], at, locale);
      if (waited) run = { ...run, pendingTriage: true };
      sendToLead(said, at);
      return;
    }
    if (released && !run.jobs?.some(isActive) && !answersWait()) {
      // 取りまとめ役の番の失敗で預かっていた報告が、この発言で渡せるようになった：発言と一緒に渡す
      // （預かりに回すと、取りまとめ役は報告を待ったまま番が来ず、発言も報告も渡らない）。
      // ほかに動いている仕事があるときは、今までどおり報告を先に渡し、発言はその番のあとに渡す
      const extra: OfficeEffect[] = [];
      const before = run;
      if (triage) run = planChoices(run, held[0] ?? text, at);
      const next = collectReports(run, office, at, extra, locale);
      const sent = extra.find((e): e is Extract<OfficeEffect, { t: "send" }> => e.t === "send" && e.staffId === lead.id);
      if (sent) {
        run = { ...next, ...left };
        effects.push(...extra.filter((e) => e !== sent));
        return sendToLead(`${said}\n\n${sent.text}`, at);
      }
      run = before;
    }
    if (held.length + (run.pausedRequests?.length ?? 0) >= MAX_PENDING) {
      run = pushLog(inquiry ? dropQueued(run, true) : run, { kind: "system", staffId: null, text: t("engine.queueFull", { n: MAX_PENDING }), at });
      return;
    }
    run = { ...run, pending: [...held, text], pendingTarget: held.length && run.pendingTarget ? run.pendingTarget : requestTarget(office) };
    // 返事待ちの間に預かった指示は、渡すときに、どの仕事への指示かを取りまとめ役に選んでもらう
    if (triage && run.parallel && (run.awaiting.length || run.jobs?.some(isActive) || run.leadTurn?.delivered?.length)) {
      run = { ...run, pendingTriage: true };
    }
    run = pushLog(run, { kind: "system", staffId: null, text: t("engine.queued", { name: agentName(office, lead) }), at });
  };
  const sendToLead = (text: string, at: number) => {
    run = setStaff(run, lead.id, { status: "working", bubble: t("engine.thinking"), ...clearTurn() });
    run = { ...run, busy: true, usage: openClock(run.usage, at) };
    effects.push({ t: "send", staffId: lead.id, text });
  };

  switch (input.t) {
    case "goal": {
      const change=input.change;
      if (change.action==="clear") {
        if (change.goal!==run.localGoal || run.localGoal?.status==="active") return {run,effects};
        run=pushLog({...run,localGoal:undefined},{kind:"system",staffId:null,text:t("goal.cleared"),at:input.at});
        return {run,effects};
      }
      const goal=startGoal(office,run,change,tokenBudget);
      if (!goal) return {run,effects};
      // 同じゴールの再開は、前の答えを閉じない（届いたか分からない答えを、本人がそのゴールの中で送り直せる）
      run=beginFreshJob(run,change.action!=="resume");
      const {inputTokens,outputTokens,unsplitTokens,activeMs}=goal;
      run={...run,localGoal:goal,briefed:true,usage:{...run.usage,forGoal:true,tokenBudget:goal.budget,
        inputTokens,outputTokens,unsplitTokens,activeMs}};
      run=titleJob(run,goal.objective);
      run=pushLog(run,{kind:"boss",staffId:null,at:input.at,text:t(change.action==="set"?"goal.started":"goal.resumed",
        {objective:goal.objective,limit:goal.budget.toLocaleString(locale)})});
      run=setStaff(run,lead.id,{task:clip(goal.objective,28)});
      sendToLead(BOSS_PREFIX+goalPrompt(goal),input.at);
      return {run,effects};
    }
    case "compact": {
      const rt=run.staff[lead.id];
      if (!canCompact(run,office) || !rt?.cliSessionId || (rt.status!=="idle" && rt.status!=="done")) return {run,effects};
      run=setStaff(run,lead.id,{ ...clearTurn(), status:"working", compaction:{previous:rt.status},
        turnAt:input.at, activityAt:input.at, bubble:t("compact.busy") });
      effects.push({t:"compact",staffId:lead.id,expected:rt.cliSessionId,...(input.idleUntil !== undefined && {idleUntil:input.idleUntil})});
      return {run:settle(run,input.at),effects};
    }
    case "remember_send":
      if (input.staffId === lead.id && run.staff[lead.id]?.status === "working" && run.busy)
        run = { ...run, continuation: input.value };
      return { run, effects };
    case "interruption_sent":
      if (run.interruption === input.value) {
        run = { ...run };
        delete run.interruption;
      }
      return { run, effects };
    case "send_withdrawn": {
      // 答えを渡す送信を、送る前に取り下げた。auto＝完全自動が切られた・その確認・質問が取り下げられた：
      // 利用者の代わりの答えは外して利用者の判断待ちへ戻し、利用者の答えは回答済みに戻す（次の番で渡す）。
      // unsaved＝送る前の保存ができなかった：届いたか分からない扱いにして、自動では送り直さない
      const ids = new Set(input.asks);
      const restored: OfficeAsk[] = [];
      run = { ...run, asks: run.asks?.map((a): OfficeAsk => {
        if (!ids.has(a.id) || a.state !== "sending") return a;
        if (input.reason === "unsaved") return { ...a, state: "unknown" };
        if (!a.auto) return { ...a, state: "answered" };
        const { answer: _a, auto: _u, ...rest } = a;
        restored.push(a);
        return { ...rest, state: "held" };
      }) };
      if (!run.asks?.length) delete run.asks;
      if (run.leadTurn?.answers?.some((id) => ids.has(id))) {
        // 送っていない番：渡したことにしていた報告は、受け取ったか分からない扱いにせずに戻す
        run = restoreDelivered(run);
        if (run.staff[lead.id]?.status === "working") run = setStaff(run, lead.id, { ...clearTurn(), ...leadRest(run, locale) });
      }
      if (input.reason === "unsaved") {
        run = { ...run, holdDelivery: true };
        run = pushLog(run, { kind: "system", staffId: null, text: jobT("jobs.answerUnsaved", locale, { n: input.asks.length }), at: input.at });
      } else {
        // 取り下げた答えが残っていたときだけ知らせる（取り消し・停止で先に外れた確認・質問は、その操作が知らせている）
        const who = office.staff.find((s) => s.id === input.staffId);
        const approval = restored.find((a) => a.kind === "approval");
        if (approval) run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoRevokedApproval", { title: approval.text }), at: input.at });
        else if (restored.length) run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoRevokedAnswer", { name: agentName(office, who) }), at: input.at });
      }
      return { run: settle(run, input.at), effects };
    }
    case "delegate":
    case "task_resume": {
      const fromTool = input.t === "delegate" || input.by === "lead";
      const leader = run.staff[lead.id];
      if (run.officeId !== office.id || needsFileCheck(run) || !office.workspace || !leader ||
          (fromTool && (!leader.started || leader.status !== "working")) ||
          run.usage.budgetStopped || bossBlocks(run) || run.limitWait || run.permissions.length) return { run, effects };
      // どの仕事への指示かをまだ決めていない番（候補の一覧を渡した番）では、道具で頼まない・頼み直さない。
      // 決める前に担当を動かすと、対象が決まらないまま作業が進み、報告や成果物が別の仕事に混ざる
      if (fromTool && run.leadTurn?.choices) return { run, effects };
      let member: Staff, text: string, previous: string | undefined;
      const limits: TaskLimits = {};
      if (input.t === "delegate") {
        const target = findStaffByAddress(office, input.address);
        if (!target || !run.staff[target.id] || run.awaiting.includes(target.id) || blockedAssignment(run, target.id) ||
            !["idle", "done"].includes(run.staff[target.id].status) ||
            !input.text.trim() || input.text.length > MAX_THREAD_TEXT || !mayRelay(office, input.text)) return { run, effects };
        if (input.limits?.role !== undefined) {
          if (!isTaskRole(input.limits.role)) return { run, effects };
          limits.role = input.limits.role;
        }
        if (input.limits?.approvalRequired || autoLevelOf(office) === "ask") limits.approvalRequired = true;
        member = target;
        text = input.text.trim();
      } else {
        const task = taskFor(office, run, input.taskId);
        if (!task || !canResumeTask(office, run, task.member, task.row, input.by)) return { run, effects };
        member = task.member;
        text = task.row.text;
        previous = task.row.id;
        if (task.row.delegation.role) limits.role = task.row.delegation.role;
        if (task.row.delegation.approvalRequired) limits.approvalRequired = true;
        // 利用者が、止めた仕事の依頼を続きから頼んだ：その仕事に戻して進める（いまの仕事の報告・完了・RUNner の記録に混ぜない）
        // 戻り先は依頼の記録に残した仕事の番号だけで決める（担当の名前から当てない・canResumeTask で確かめ済み）
        if (!fromTool) {
          const found = resumeHome(run, task.row);
          const home = found && found !== "current" ? found : undefined;
          // いまの仕事を本人が再開した：会話の預かりを解く（預かった報告は、再開した担当の報告と一緒に見せ直す）
          if (found === "current" && run.holdDelivery) { run = { ...run }; delete run.holdDelivery; }
          // 止めて置いた・止めた仕事を本人が再開した：会話の預かりは、ほかの動いている仕事ごとの預かりに移す
          // （再開した仕事の報告だけを渡せるようにする。ほかの預かった報告はそのまま預かる）
          if (home && run.holdDelivery) run = spreadHold(run, input.at);
          if (home) {
            run = { ...run, jobs: run.jobs!.map((j) => {
              if (j.id !== home.id) return j;
              // 本人が再開した：その仕事の預かり（held）も解く（再開した担当の報告を渡せるように）
              const { state: _s, halted: _h, uncertain: _u, held: _held, ...rest } = j;
              const halted = (j.halted ?? []).filter((x) => x !== member.id);
              return { ...rest, staff: [...new Set([...j.staff, member.id])], ...(halted.length ? { halted } : {}) };
            }) };
          }
        }
        // 受け取り不明で戻した前の報告は消さない（利用者が話しかけたら、取りまとめ役へもう一度見せる）
        // ほかの仕事に残っている同じ担当の報告も消さない（再開する依頼の仕事の報告だけを入れ替える）
        const own = jobOf(run, member.id)?.id;
        run = { ...run, reports: run.reports.filter(r => r.staffId !== member.id || r.uncertain || r.job !== own) };
      }
      // 実行されたか分からないまま止めた依頼の担当には、取りまとめ役からは同じ仕事の中で頼み直さない（利用者の再開は通す）
      if (fromTool && heldFor(run, member.id)) return { run: noteHeld(run, office, member, input.at, locale), effects };
      if (!fromTool) run = previous ? releaseHeld(run, member.id, { task: previous }) : releaseHeld(run, member.id, { job: run.jobId });
      run = noteHelper(run, member.id, fromTool ? run.leadTurn?.id : undefined, !!previous && lastDelegation(run, member.id)?.id === previous);
      run = startDelegation(office, run, lead, member, text, input.at, effects, locale, previous, limits,
        input.t === "delegate" ? { name: input.job } : undefined);
      // この返事のうちに道具で始めた依頼として覚える（同じ依頼を「送っていない」と言わない）
      if (fromTool && leader.status === "working") {
        run = setStaff(run, lead.id, { begun: [...(run.staff[lead.id].begun ?? []), begunKey(member.id, text)] });
      }
      if (!run.awaiting.includes(member.id)) run = { ...run, awaiting: [...run.awaiting, member.id] };
      if (leader.status !== "working") {
        run = setStaff(run, lead.id, { status: "waiting", bubble: t("engine.handedOff", { names: agentName(office, member) }) });
      }
      return { run: settle(run, input.at), effects };
    }
    case "task_stop": {
      const task = taskFor(office, run, input.taskId);
      // どの仕事への指示かを決める前の番では、取りまとめ役の道具で止めない（対象が決まってから [[取消:番号]] で止める）
      if (!task || !canStopTask(run, task.member, task.row) ||
          (input.by === "lead" && (!run.staff[lead.id]?.started || run.staff[lead.id].status !== "working" || !!run.leadTurn?.choices))) return { run, effects };
      const member = task.member;
      const rt = run.staff[member.id];
      const note = t("task.stopped", { name: agentName(office, member) });
      run = keepUnfinished(run, office, member, rt, input.at, locale, true);
      run = endDelegation(run, member.id, "stopped", input.at, input.by);
      run = pushThread(office, run, member, "system", note, input.at);
      run = pushLog(run, { kind: "system", staffId: null, text: note, at: input.at });
      run = setStaff(run, member.id, { status: "idle", started: false, bubble: null, ...clearTurn() });
      run = keepReport({ ...run, permissions: run.permissions.filter(p => p.staffId !== member.id) },
        { staffId: member.id, text: "この依頼は停止されました。成果として扱わず、利用者の新しい依頼なしに再送・代行しないでください。", failed: true, files: [],
          ...(jobOf(run, member.id) ? { job: jobOf(run, member.id)!.id } : {}) }, input.at);
      effects.push({ t: "stop", staffId: member.id });
      return { run: settle(collectReports(run, office, input.at, effects, locale), input.at), effects };
    }
    case "organize":
      if (input.staffId !== lead.id && mayOrganize(run, input.staffId)) {
        run = setStaff(run, input.staffId, { placement: placement(input.choice, input.at, input.reminders) });
      }
      return { run, effects };
    case "stop_confirmed": {
      const before = run.jobs ?? [];
      run = confirmStopped(run, input.staffId);
      for (const job of before) {
        if (job.state === "cancelled" && !run.jobs?.some((j) => j.id === job.id)) {
          run = pushLog(run, { kind: "system", staffId: null, at: input.at, text: jobT("jobs.cancelled", locale, { title: jobLabel(job.title, locale) }) });
        }
      }
      return { run, effects };
    }
    case "stop_failed": {
      const member = office.staff.find((s) => s.id === input.staffId);
      if (!run.stopping?.includes(input.staffId)) return { run, effects };
      run = stopUnconfirmed(run, input.staffId);
      run = pushLog(run, { kind: "system", staffId: null, at: input.at, text: jobT("jobs.stopUnknown", locale, { name: agentName(office, member) }) });
      return { run, effects };
    }
    case "job_cancel": {
      const exists = input.job === run.jobId || !!run.jobs?.some((j) => j.id === input.job && j.state !== "cancelled");
      if (!exists) return { run, effects };
      const current = input.job === run.jobId;
      // 取りまとめ役のいまの番がこの仕事に向いていれば、その番も止める。どの仕事への指示かを選んでもらう番（choices）は、
      // 別の仕事の指示を振り分けている途中なので止めない（返事は版の照合で、取り消した仕事に向けては実行されない）
      const turn = run.leadTurn;
      const lrt0 = run.staff[lead.id];
      // 道具の許可を待っている番（待ちの状態でも番は途中）も止める：取り消したあとに残った許可の札で操作を続けさせない
      const permWait = !!lrt0 && lrt0.status === "waiting" && run.permissions.some((p) => p.staffId === lead.id);
      const stopLead = !!turn && turn.job === input.job && !turn.choices && !!lrt0 && (lrt0.status === "working" || permWait);
      run = cancelAndStop(run, office, input.job, input.at, effects, locale, "user", stopLead ? lead : undefined);
      const lrt = run.staff[lead.id];
      if (lrt && lrt.status !== "working" && (lrt.status === "waiting" || current || stopLead) && !waitsForBoss(run, lead.id)) {
        run = setStaff(run, lead.id, leadRest(run, locale));
      }
      return { run: settle(collectReports(run, office, input.at, effects, locale), input.at), effects };
    }
    case "ask_resend": {
      // 送り直すのは、利用者が画面で選んだ「届いたか分からない」答えだけ（仕事への確認・質問で、答えの文があるもの）。
      // 利用者の操作として扱う（完全自動の答えでも、利用者が選んだ時点で利用者の答えにする＝完全自動の取り下げの対象にしない）。
      // 渡す先・渡せないときの扱いは、ほかの回答済みの答えと同じ（presentAsks・collectReports）：仕事が続いていれば次の番で渡し、
      // 止まっていれば質問への答えは止めた指示に残し、確認と残せない答えは取り下げる
      const ask = run.asks?.find((a) => a.id === input.askId);
      if (!ask || ask.state !== "unknown" || ask.route !== "job" || !ask.answer) return { run, effects };
      run = { ...run, asks: run.asks!.map((a): OfficeAsk => {
        if (a.id !== ask.id) return a;
        const { auto: _auto, ...rest } = a;
        return { ...rest, state: "answered" };
      }) };
      const live = askLive(run, ask);
      // 送り直しは利用者が話しかけたのと同じに扱う：取りまとめ役の番の失敗で預かっていた報告も、断りを付けて一緒に渡せる
      if (live) run = releaseHolds(run);
      run = pushLog(run, { kind: "system", staffId: null, at: input.at, text: jobT(live ? "jobs.answerResend" : "jobs.answerResendGone", locale) });
      return { run: settle(run, input.at), effects };
    }
    case "ask_dismiss": {
      // 消せるのは、どの AI にも渡していない記録だけ（提示中・回答済み・渡している途中のものは消さない）
      const ask = run.asks?.find((a) => a.id === input.askId);
      if (!ask || (ask.state !== "unknown" && ask.state !== "unassigned" && ask.state !== "closed")) return { run, effects };
      return { run: removeAsks(run, new Set([ask.id])), effects };
    }
    case "idle_stopped":
      // 停止処理中に次の依頼が来ていても、その内容や会話番号には触れない。
      if (run.staff[input.staffId]) run = setStaff(run, input.staffId, { started: false });
      return { run, effects };

    case "direct": {
      const text = input.text.trim();
      const member = office.staff.find((s) => s.id === input.staffId);
      if (!text || !member || !knownAgent(member.provider) || !knownAgent(lead.provider) || !canDirect(run, office, member.id)) return { run, effects };
      run = releaseHeld(run, member.id, { job: run.jobId });
      if (run.staff[lead.id]?.status === "done") run = beginFreshJob(run);
      // 直接の依頼の文から題を付けたら印を付ける（取りまとめ役に渡す候補・知らせには題を出さない）
      const titled = !run.usage.title;
      run = titleJob(run, text);
      if (titled && run.usage.title) run = { ...run, usage: { ...run.usage, titleDirect: true } };
      run = noteHelper(run, member.id);
      run = pushThread(office, run, member, "direct", text, input.at);
      run = pushLog(run, { kind: "boss", staffId: null, text: t("crew.directTo", { name: agentName(office, member), text }), at: input.at });
      // 本人からの直接の依頼には仕事名が無い。前の仕事名を残さない（別の仕事に見せない）
      run = setStaff(run, member.id, { status: "working", task: clip(text, 28), bubble: t("engine.thinking"), job: undefined, ...clearTurn() });
      run = setStaff(run, lead.id, { status: "waiting", task: clip(text, 28), bubble: t("engine.handedOff", { names: agentName(office, member) }) });
      // 止めた仕事に残した報告は消さない（canDirect が、いまの仕事と動いている仕事の報告が無いことを確かめている）
      run = { ...run, briefed: true, awaiting: [member.id], reports: [...run.reports,
        { staffId: NOTE, text: `【利用者から${agentName(office, member)}への直接の依頼】\n${text}`, files: [], failed: false, directTo: member.id,
          ...(input.attached ? { directAttachment: true } : {}) },
      ] };
      effects.push({ t: "send", staffId: member.id, text: BOSS_PREFIX + text });
      return { run: settle(run, input.at), effects };
    }

    case "starting_fresh": {
      const prev = run.staff[input.staffId];
      const who = office.staff.find((s) => s.id === input.staffId);
      // 画面には前のやり取りが残っている。AI に伝わっていないことを、理由と一緒に会話に残す。
      if (who && (prev?.cliSessionId || prev?.forgot)) {
        const name = agentName(office, who);
        const same = !!prev.cliSessionId && sameSession(prev.sessionKey, input.sessionKey);
        // 前の版で話していた会話は、印の形が変わって続きから始められない。
        const old = !!prev.cliSessionId && (prev.sessionKey === undefined || prev.sessionKey === oldSessionKey(office, who));
        const text = old ? t("engine.resumeLost", { name }) : !same ? t("engine.startsFresh", { name })
          : prev.cliPlace === input.place ? "" : input.place ? t("engine.movedToWsl", { name, place: input.place }) : t("engine.movedToPc", { name });
        if (text) run = noteStart(office, run, who, input.at, text);
      }
      // 起動完了より先に新しい番号が届く場合があるため、古い番号は起動前に消す。
      // 利用枠は場所ごとのログインの物。場所を変えたら、前の場所の数字を残さない。
      if (run.limits && prev?.cliPlace !== input.place) {
        run = { ...run, limits: run.limits.filter((limit) => limit.source !== "codex") };
      }
      run = setStaff(run, input.staffId, { started: false, sessionKey: input.sessionKey, cliPlace: input.place, cliSessionId: null, forgot: undefined, context: undefined, latestInput: undefined, contextSize: undefined,
        before: prev?.cliSessionId ? { key: input.sessionKey, cliSessionId: prev.cliSessionId, onThisPc: prev.onThisPc, sessionKey: prev.sessionKey,
          cliPlace: prev.cliPlace, context: prev.context, latestInput: prev.latestInput, contextSize: prev.contextSize } : undefined });
      return { run, effects };
    }
    case "fresh_undo":
      return { run: undoFresh(run, input.staffId), effects };
    case "started": {
      const prev = run.staff[input.staffId];
      // 前の会話の続きでない起動なら、前の会話の番号は捨てる（別の AI・別のフォルダの番号で続きから始めない）
      const sessionKey = input.sessionKey ?? prev?.sessionKey;
      const changed = input.fresh || sessionKey !== prev?.sessionKey;
      run = setStaff(run, input.staffId, { started: true, sessionKey, cliPlace: input.place,
        cliSessionId: input.fresh ? null : prev?.cliSessionId ?? null,
        ...(changed ? { context: undefined, latestInput: undefined, contextSize: undefined } : {}) });
      return { run, effects };
    }

    case "start_failed": {
      // 前から続いている新しい会話の失敗なら、渡した依頼が残るその会話を次も続ける。
      if (input.fresh || !run.staff[input.staffId]?.cliSessionId) run = undoFresh(run, input.staffId);
      const who = office.staff.find((s) => s.id === input.staffId);
      // 直接の依頼が担当の起動前に止まったとき（設定の確認で止めたときも、AI を起動できなかったときも）は、担当はその依頼を受け取っていない。
      // その原文を失敗報告に載せて別の AI に送らない。添付つきの依頼は下の扱い（報告が無ければ渡さない）。
      // 控えは、その担当がいる仕事で探す（直接の依頼の仕事が、別の指示で止めて置いた仕事に移っていても見落とさない）
      const home = who && !who.lead ? jobOf(run, who.id) : undefined;
      const inHome = (r: OfficeReport) => (home ? r.job === home.id : !r.job || !run.jobs?.length);
      const directOnly = home ? home.staff.every((id) => id === who!.id || id === NOTE) : run.awaiting.length === 1;
      // この担当あての控えで、担当がまだ何も報告していないもの（受け取る前）。宛先で照合する（人数から当てない）。
      // 宛先の分からない前の版の控え・受け取り不明で戻した控えは外さない（取りまとめ役へは collectReports が宛先を確かめてから渡す）
      const ownNote = who && !who.lead && run.awaiting.includes(who.id) && !run.reports.some((r) => r.staffId === who.id && inHome(r))
        ? run.reports.find((item) => inHome(item) && item.staffId === NOTE && !item.failed && !item.uncertain && item.directTo === who.id)
        : undefined;
      const run0Note = ownNote?.text;
      // 入っていない AI を選んでいるときは、直し方が分かる文にする（生のエラー文だけを出さない）
      const missing = !/session|WSL/i.test(input.message) && /program not found|command not found|no such file|cannot find the (file|path)|見つかりません|os error 2\b/i.test(input.message);
      const startMessage = `AI を起動できませんでした（${clip(input.message, 200)}）`;
      const startShown = agentFailure(input.message, locale) ?? t(missing ? "engine.cliMissing" : "engine.startError", { message: clip(input.message, 200), name: agentName(office, who) });
      const startKind = input.failure ?? (missing ? "missing" : failureKind(input.message));
      // 同じ仕事にほかの担当もいるときは、この担当あての控えだけを外し、あとは起動の失敗として今までどおり扱う（依頼の文は渡さない）
      if (ownNote && !directOnly) run = { ...run, reports: run.reports.filter((r) => r !== ownNote) };
      if (who && !who.lead && directOnly && run.awaiting.includes(who.id) && run0Note !== undefined) {
        // 外すのは、この担当あての直接の依頼の控えだけ（ほかの担当の報告・受け取り不明で戻した報告は残す）。
        // 止めて置いた仕事で、ほかに報告が残らなければ、その仕事ごと外す
        run = { ...run, awaiting: run.awaiting.filter((id) => id !== who.id), reports: run.reports.filter((r) => r !== ownNote) };
        if (home) {
          // 報告が残る・確認や質問（答えを含む）が残る仕事は、同じ番号と版のまま残す（答えの宛先を失わない）
          const kept = run.reports.some((r) => r.job === home.id) || keepsAsks(run, home.id);
          const jobs = (run.jobs ?? []).flatMap((j) => j.id !== home.id ? [j] : kept ? [{ ...j, staff: j.staff.filter((id) => id !== who.id) }] : []);
          run = dropHeld({ ...run, jobs: jobs.length ? jobs : undefined });
          // 待つものが無くなったら、取りまとめ役を待ちのままにしない
          if (run.staff[lead.id]?.status === "waiting" && !waitsForBoss(run, lead.id)) run = setStaff(run, lead.id, leadRest(run, locale));
        } else {
          run = setStaff(run, lead.id, { ...leadRest(run, locale), task: null });
          // 直接の依頼から付けた題は外す（送らなかった依頼の文を、次の仕事の題・完了の記録に使わない）
          const note = run0Note;
          const said = note ? note.slice(note.indexOf("\n") + 1).replace(/\s+/g, " ").trim().slice(0, TITLE_MAX) : "";
          if (said && run.usage.title === said) {
            const usage = { ...run.usage };
            delete usage.title;
            delete usage.titlePrivate;
            delete usage.titleDirect;
            run = { ...run, usage };
          }
        }
        if (input.toolSettingsBlocked || input.attached) {
          const message = input.toolSettingsBlocked ? input.message : t("attach.failed");
          run = pushNotice(office, run, who.id, message, input.at);
          run = failStaff(run, office, who.id, message, input.at, effects, locale);
          if (input.toolSettingsBlocked) run = pushLog(run, { kind: "system", staffId: null, text: input.message, at: input.at });
          // 添付つきの依頼は、今までどおり転送を止めたことを会話に残す
          else run = pushLog(run, { kind: "system", staffId: null, text: t("attach.noReport"), at: input.at });
        } else {
          run = pushNotice(office, run, who.id, t("engine.startFailed", { name: agentName(office, who) }), input.at);
          run = failStaff(run, office, who.id, startMessage, input.at, effects, locale, startShown, startKind);
        }
        return { run: settle(run, input.at), effects };
      }
      if (input.attached) {
        const message = t("attach.failed");
        run = pushNotice(office, run, input.staffId, message, input.at);
        run = failStaff(run, office, input.staffId, message, input.at, effects, locale);
        return { run: settle(run, input.at), effects };
      }
      run = pushNotice(office, run, input.staffId, t("engine.startFailed", { name: agentName(office, who) }), input.at);
      run = failStaff(run, office, input.staffId, startMessage, input.at, effects, locale, startShown, startKind);
      return { run: settle(run, input.at), effects };
    }

    case "steer":
      return { run: pushLog(run, { kind: "boss", staffId: null, text: input.text, at: input.at, steering: "sending" }), effects };
    case "steer_result":
      return { run: { ...run, log: run.log.map((m) => m.id === input.id && m.steering === "sending"
        ? { ...m, steering: input.sent ? "sent" : "unknown", steerTiming: input.sent ? input.timing : undefined } : m) }, effects };
    case "discard_request": {
      if (!run.pausedRequests?.includes(input.item)) return {run, effects};
      const kept = run.pausedRequests.filter(item => item !== input.item);
      return {run:{...run,pausedRequests:kept.length ? kept : undefined}, effects};
    }
    case "revise_queue": {
      // 表示後に送信済み・別の並びになった指示を変更しない。相談の受け箱は対象外。
      const { index, change } = input;
      const q = run.pending;
      if (!q || q !== input.queue || !q[index]?.startsWith(BOSS_PREFIX)) return { run, effects };
      const ahead = run.waitingFiles?.state === "queued" ? run.waitingFiles.before : undefined;
      const pending = [...q];
      if (change === "edit") {
        const body = input.text?.trim();
        if (!body || body.length > 4000 || commandInput(body)) return { run, effects };
        pending[index] = BOSS_PREFIX + body;
      } else if (change === "remove") {
        pending.splice(index, 1);
        run = { ...run, withdrawn: (run.withdrawn ?? 0) + 1 };
        if (ahead !== undefined && index < ahead && run.waitingFiles)
          run = {...run,waitingFiles:{...run.waitingFiles,before:ahead-1}};
      } else {
        const other = index + (change === "up" ? -1 : 1);
        if (ahead !== undefined && (other < ahead) !== (index < ahead)) return {run,effects};
        if (!q[other]?.startsWith(BOSS_PREFIX)) return { run, effects };
        [pending[other], pending[index]] = [q[index], q[other]];
      }
      const text = change === "edit" ? t("queue.edited", { text: input.text!.trim() })
        : change === "remove" ? t("queue.removed", { text: clip(q[index].slice(BOSS_PREFIX.length), 80) }) : t("queue.moved");
      return { run: pushLog({ ...run, pending, pendingTarget: pending.length ? run.pendingTarget : undefined }, { kind: "system", staffId: null, text, at: input.at }), effects };
    }
    case "boss": {
      const text = input.text.trim();
      if (!text || run.staff[lead.id]?.planning || run.staff[lead.id]?.compaction ||
          (input.planning && (!canPlan(run, office) || input.attached || input.filePoint || input.routine))) return { run, effects };
      if (input.resume) {
        const kept = run.pausedRequests?.filter(item => item !== input.resume);
        run = {...run,pausedRequests:kept?.length ? kept : undefined};
        // 答える前に止まった仕事への答えを送り直した：その仕事にも、いまの仕事にも入れず、新しい仕事として始める
        if (input.resume.job && !currentHasWork(run) && run.staff[lead.id]?.status !== "done") {
          const usage = { ...run.usage, startedAt: null };
          delete usage.title;
          delete usage.titlePrivate;
          delete usage.titleDirect;
          run = { ...run, jobAt: input.at, usage, ...(run.jobId !== undefined ? { jobId: uid("job", input.at) } : {}) };
          delete run.jobRev;
        }
      }
      // 利用者の最新の選択（返事を待つ間も新しい仕事として受け付けるか）。預かった指示を渡すときにも使う
      if (!!input.parallel !== !!run.parallel) {
        // オフにしても、オンのときに預かった指示は、渡すときに仕事を選ばせる（選ぶ印は振り分けるまで残す）
        run = input.parallel ? { ...run, parallel: true } : (({ parallel: _p, ...rest }) => rest)(run);
      }
      if (run.checkingRecipient && leadFree(run, lead.id)) run = { ...run, checkingRecipient: undefined };
      // 利用者が話したら、送っていない依頼をまた取りまとめ役に確かめてもらえる
      if (run.unsentAsked) run = { ...run, unsentAsked: undefined };
      // 質問への答えは、画面が表示していた質問の番号で受け付ける（本文・いちばん新しい質問からは推し量らない）。
      // 表示していた質問がもう無い・宛先の仕事が止まった答えは、どの AI にも渡さず、本人が送り直せるように残す
      const fate = answerFate(run, input);
      if (fate && fate.kind !== "answer") {
        run = keepAnswer(run, office, lead, fate, text, input.at, locale, !!input.attached || !!input.filePoint);
        // 答えを待っていた質問が無くなった：その間にそろっていた報告があれば渡す（ここで渡さないと、次の指示も預かったまま進まなくなる）
        return { run: settle(collectReports(run, office, input.at, effects, locale), input.at), effects };
      }
      // 利用者が話したら、取り消しで止めていた次の確認・質問を出せる
      if (run.askPause && !input.routine) { run = { ...run }; delete run.askPause; }
      // 宛先の仕事が止まったまま出している質問に、利用者が番号を付けずに話した（答えではない）：その質問は閉じ、
      // ほかの仕事の確認・質問を出せるようにする（答えずに放っておかれても、ほかの仕事を止め続けない）。
      // 閉じた質問は宛先（仕事の番号・版）と本文を記録に残す（closed。あとでその番号の答えが届いたら、元の仕事の番号を付けて止めた指示に残す）
      const dead = !fate && !input.routine ? shownAsk(run) : undefined;
      if (dead && dead.route === "job" && !askLive(run, dead)) {
        run = input.quoted === dead.id ? removeAsks(run, new Set([dead.id])) : pushLog(trimAskRecords(updateAsk(run, dead.id, { state: "closed" })),
          { kind: "system", staffId: null, at: input.at, text: jobT(dead.kind === "approval" ? "jobs.approvalClosed" : "jobs.questionClosed", locale, { title: jobLabel(dead.text, locale) }) });
      }
      // 取りまとめ役の番の失敗で預かっていた報告は、利用者が話しかけたら渡せる（定期実行では解かない）
      const released = (!!run.holdDelivery || !!run.jobs?.some((j) => j.held)) && !input.routine;
      if (released) run = releaseHolds(run);
      if (fate) {
        // 答えはその質問の仕事・版にだけ渡す。その仕事のほかの確認・質問の答えがそろってから、報告と一緒に渡す（collectReports）
        run = updateAsk(run, fate.ask.id, { state: "answered", answer: `${BOSS_PREFIX}${text}` });
        run = pushLog(run, { kind: "boss", staffId: null, text, at: input.at, instruction: !input.attached,
          ...(input.attached ? { manualAttachment: true } : {}),
          ...(input.filePoint && !run.pending?.length ? { filePoint: input.filePoint } : {}) });
        run = { ...run, briefed: true };
        run = collectReports(run, office, input.at, effects, locale);
        if (!effects.some((e) => e.t === "send" && e.staffId === lead.id)) {
          run = pushLog(run, { kind: "system", staffId: null, text: jobT("jobs.answerQueued", locale, { name: agentName(office, lead) }), at: input.at });
        }
        return { run: settle(run, input.at), effects };
      }
      // 「完了」と言われたあとの指示だけを新しい仕事として数え直す（途中の相談では数字を消さない）
      const fresh = !input.routine?.id.startsWith("limit.") && !run.busy && run.awaiting.length === 0 &&
        !anyWaiting(run) && run.staff[lead.id]?.status === "done";
      if (fresh) run = beginFreshJob(run);
      // 返事を待つ間に別の仕事として受ける指示は、受け付けるときに題を付け直す
      const triage = !input.planning && !input.routine;
      const parallel = triage && !leadFree(run, lead.id) && canStartParallelJob(run, office);
      // 完了のあとも残っている担当を待つ間の指示は、次の仕事の題になる（預かりから渡すときに付ける）
      if (run.staff[lead.id]?.status !== "done" && !parallel) run = titleJob(run, text);
      const now = leadFree(run, lead.id) || parallel;
      run = pushLog(run, { kind: "boss", staffId: null, text, at: input.at,
        instruction: !input.planning && !input.attached && !input.routine && now,
        ...(input.attached && !input.routine && now ? { manualAttachment: true } : {}),
        ...(!input.routine && input.filePoint && now && !run.pending?.length
          ? { filePoint: input.filePoint } : {}) });
      run = setStaff(run, lead.id, { task: fresh ? clip(text, 28) : run.staff[lead.id]?.task ?? clip(text, 28) });
      run = { ...run, briefed: true };
      sendOrHold(`${BOSS_PREFIX}${text}`, input.at, triage, released);
      if (input.planning) run = setStaff(run, lead.id, { planning: true, bubble: t("plan.working") });
      return { run, effects };
    }

    case "inquiry": {
      const text = input.text.trim();
      if (!text) return { run, effects };
      const id = uid("q", input.at);
      run = addInquiry(run, { id, text, at: input.at, reply: null, replyAt: null });
      run = pushNotice(office, run, null, t("engine.inquiry"), input.at);
      if (!run.staff[lead.id]?.task) run = setStaff(run, lead.id, { task: clip(t("engine.inquiryTask", { text }), 28) });
      sendOrHold(inquiryMessage(text), input.at);
      return { run, effects };
    }

    case "approve": {
      const ap = shownAsk(run);
      if (!ap || ap.kind !== "approval") return { run, effects };
      // どの確認への答えかを番号で確かめる（画面が表示していた確認と違えば何もしない。古い通知・二度押しで別の確認を通さない）。
      // 番号の無い答えは、仕事に番号の無い会話（前の版の会話）でだけ受け付ける
      if (input.approvalId !== undefined ? input.approvalId !== ap.id : numbered(run)) return { run, effects };
      // 確認への答えも利用者の発言なので、送っていない依頼の聞き直しをもう1回できるようにする
      run = { ...run, unsentAsked: undefined };
      if (run.askPause) { run = { ...run }; delete run.askPause; }
      if (!askLive(run, ap)) {
        // 確認した仕事が止まった・取り消された：OK も差し戻しも、どの AI にも渡さない。書いた直しの文は「止めた指示」に残す
        run = removeAsks(run, new Set([ap.id]));
        if (run.staff[lead.id]?.status === "waiting" && !waitsForBoss(run, lead.id)) run = setStaff(run, lead.id, leadRest(run, locale));
        const note = input.comment.trim(), kept = resumableText(note) && (run.pending?.length ?? 0) + (run.pausedRequests?.length ?? 0) < MAX_PENDING;
        if (note) run = pushLog(run, { kind: "boss", staffId: null, text: note, at: input.at, instruction: false });
        if (kept) run = { ...run, pausedRequests: [...(run.pausedRequests ?? []), { text: note, at: input.at, target: requestTarget(office), ...(ap.job ? { job: ap.job } : {}) }] };
        run = pushLog(run, { kind: "system", staffId: null, at: input.at, text: jobT(kept ? "jobs.approvalGoneKept" : "jobs.approvalGone", locale, { title: jobLabel(ap.text, locale) }) });
        return { run: settle(run, input.at), effects };
      }
      run = { ...run, cheerAt: input.ok ? input.at : run.cheerAt };
      const comment = input.comment.trim();
      run = pushLog(run, {
        kind: "boss",
        staffId: null,
        text: t(input.ok ? "engine.approved" : "engine.rejected", { title: ap.text, comment: comment ? t("engine.comment", { comment }) : "" }),
        at: input.at,
      });
      run = updateAsk(run, ap.id, { state: "answered", answer: input.ok
        ? `【利用者から】「${ap.text}」は OK です。${comment ? `\n${comment}` : ""}\n続きを進めてください。`
        : `【利用者から】「${ap.text}」は差し戻しです。${comment ? `\n直してほしい点: ${comment}` : "\n直してほしい点は書かれていません。どこを直すかを質問してください。"}` });
      // 確認への答えも利用者の発言：預かった報告を渡せるようにする（答えと一緒か、手が空いた次の番で見せ直す）
      run = releaseHolds(run);
      run = collectReports(run, office, input.at, effects, locale);
      return { run: settle(run, input.at), effects };
    }

    case "provider_answer": {
      const ask = run.permissions.find(p => p.id === input.askId);
      if (!ask?.questions || (input.picks !== null && !canAnswerProvider(ask.questions,input.picks))) return { run, effects };
      run = { ...run, permissions:run.permissions.filter(p => p !== ask) };
      effects.push({ t:"permission", staffId:ask.staffId, requestId:ask.requestId, allow:false,
        ...(input.picks && { picks:input.picks }) });
      if (!run.permissions.some(p => p.staffId === ask.staffId)) {
        run = setStaff(run, ask.staffId, { status:"working", bubble:t("engine.continuing") });
      }
      return { run:settle(run,input.at), effects };
    }

    case "permission": {
      const ask = run.permissions.find((p) => p.id === input.askId);
      if (!ask || ask.questions) return { run, effects };
      if (input.note !== undefined) {
        const who = office.staff.find(s => s.id === ask.staffId);
        const rt = run.staff[ask.staffId];
        if (input.allow || !shareable(input.note, 2000) || !who || !rt?.started || rt.status !== "waiting" ||
            rt.planning || rt.compaction || (who.provider !== "claude" &&
              !(who.provider === "codex" && rt.steerTurn && ask.requestId.startsWith("codex.")))) {
          // 依頼が変わった場合、許可も返さず札を残す。
          return { run, effects };
        }
        const text = input.note.trim();
        run = pushLog(run, { kind: "boss", staffId: ask.staffId, text, at: input.at, steering: "sending" });
        const id = run.log.at(-1)!.id;
        effects.push({ t: "permission", staffId: ask.staffId, requestId: ask.requestId, allow: false,
          redirect: { id, text, ...(who.provider === "codex" && { turn: rt.steerTurn }) } });
      } else effects.push({ t: "permission", staffId: ask.staffId, requestId: ask.requestId, allow: input.allow });
      run = { ...run, permissions: run.permissions.filter((p) => p.id !== ask.id) };
      // 外へ送る前の確認（OpenCode）を断った：このターンの依頼は AI に届いていない（Rust は送らずに interrupted で終える）
      if (!input.allow) run = setStaff(run, ask.staffId, { denied: true, ...(ask.requestId.startsWith(SEND_OUTSIDE) ? { unsent: true as const } : {}) });
      const stillAsked = run.permissions.some((p) => p.staffId === ask.staffId);
      if (!stillAsked) run = setStaff(run, ask.staffId, { status: "working", bubble: input.allow ? t("engine.continuing") : t("engine.alternative") });
      return { run: settle(run, input.at), effects };
    }

    case "auto": {
      // 切り替えたことを記録に残す（いつから自動で進めたかが、あとで分かるように）
      const level = autoLevelOf(office);
      run = pushLog(run, { kind: "system", staffId: null, at: input.at,
        text: [t(`auto.set.${level}`), level === "ask" && unaskedText(office.staff, locale)].filter(Boolean).join("\n") });
      if (level === "ask") return { run, effects };
      // 本人への質問・対話中の確認・仕事別の確認は切り替え後も本人を待つ。
      const unanswered = run.permissions.filter(p => p.questions ||
        manualPermission(run, office.staff.find(s => s.id === p.staffId), p.requestId));
      const actions = run.permissions.filter(p => !unanswered.includes(p));
      for (const ask of actions) {
        effects.push({ t: "permission", staffId: ask.staffId, requestId: ask.requestId, allow: true });
        if (!unanswered.some(p => p.staffId === ask.staffId)) run = setStaff(run, ask.staffId, { status: "working", bubble: t("engine.continuing") });
        // 札に出していた文（4000字まで・切った字数つき）を残す。引数に鍵らしい文字があれば道具の名前だけ
        run = pushAutoLog(office, run, ask.staffId, autoLogText(ask.text, ask.toolName, locale, { hidden: ask.private }), input.at);
      }
      if (actions.length > 0) run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoAllowedAll", { n: actions.length }), at: input.at });
      run = { ...run, permissions: unanswered };
      if (unanswered.length) return {run:settle(run,input.at),effects};
      // 「ほぼ全自動」は道具の許可まで。できあがりの確認と質問は、利用者を待ったままにする
      if (level !== "full") return { run: settle(run, input.at), effects };
      // 提示中の確認・質問にも、利用者の代わりに答える（回数の上限まで。どの仕事かを確かめる質問は除く）。届けるのは collectReports
      const shown = shownAsk(run);
      if (shown && askLive(run, shown) && canAuto(run, shown)) run = updateAsk(run, shown.id, { state: "held" });
      run = presentAsks(run, office, input.at, effects, locale, true);
      run = collectReports(run, office, input.at, effects, locale);
      return { run: settle(run, input.at), effects };
    }

    case "sync": {
      // AIを消した・入れ替えたあと：いない人の報告は待たない。そろっていれば依頼を受ける AIに渡す
      run = reconcileRun(run, office, { locale });
      const leadRt = run.staff[lead.id];
      if (leadRt?.status === "waiting" && !waitsForBoss(run, lead.id) && !run.permissions.some((p) => p.staffId === lead.id)) {
        if (run.awaiting.length === 0 && run.reports.length === 0) run = setStaff(run, lead.id, { status: "idle", bubble: null });
        else run = collectReports(run, office, input.at, effects, locale);
      }
      return { run: settle(run, input.at), effects };
    }

    case "suspend": {
      run = interruptDelegations(run, input.at);
      if (run.checkingRecipient) run = { ...run, checkingRecipient: undefined };
      // 会社を切り替える・消す：起動している AI を全部止める。確認・質問の札は残す（戻ってきたら続けられる）
      let halted = false;
      for (const s of office.staff) {
        const rt = run.staff[s.id];
        if (!rt) continue;
        if (rt.status === "working" || (rt.status === "waiting" && !waitsForBoss(run, s.id))) {
          halted = true;
          run = keepUnfinished(run, office, s, rt, input.at, locale, true);
        }
        if (rt.started || rt.status === "working" || rt.status === "waiting") effects.push({ t: "stop", staffId: s.id });
        run = setStaff(run, s.id, { started: false, ...clearTurn(), status: rt.status === "working" || (rt.status === "waiting" && !waitsForBoss(run, s.id)) ? "idle" : rt.status, bubble: rt.status === "working" ? null : rt.bubble });
      }
      run = returnTurnNote(run);
      run = keepsJobs(run)
        ? haltAll({ ...run, permissions: [] }, input.at, locale, effects.flatMap((e) => (e.t === "stop" && e.staffId !== lead.id ? [e.staffId] : [])))
        : closeJobs(dropTurn({ ...run, awaiting: [], reports: [], permissions: [] }));
      run = pausePending(run, office, input.at, locale);
      if (input.moved && halted) run = pushLog(run, { kind: "system", staffId: null, text: t("engine.movedAway"), at: input.at });
      return { run: settle(run, input.at), effects };
    }

    case "stop": {
      run = interruptDelegations(run, input.at, "user");
      if (run.checkingRecipient) run = { ...run, checkingRecipient: undefined };
      for (const s of office.staff) {
        const rt = run.staff[s.id];
        if (rt && (rt.status === "working" || rt.status === "waiting" || hasProviderWork(rt))) {
          effects.push({ t: "stop", staffId: s.id });
          // 予算で止めるときは、呼び出し元（stopAtBudget）が先に残している
          if (!input.budget) run = keepUnfinished(run, office, s, rt, input.at, locale, true);
          // 止めた AI は起動し直しになる（続きは CLI 側の会話の続きから）
          run = setStaff(run, s.id, { status: "idle", bubble: null, ...clearTurn(), started: false });
        }
      }
      // 止めた仕事の「送っていない依頼」を次の別の指示へ持ち越さない（止めた仕事を再開させない）
      const cleared = { ...markStopped(returnTurnNote(run)), permissions: [], unsentNote: undefined, unsentAsked: undefined };
      run = keepsJobs(run)
        ? haltAll(cleared, input.at, locale, effects.flatMap((e) => (e.t === "stop" && e.staffId !== lead.id ? [e.staffId] : [])))
        : closeJobs(dropTurn({ ...cleared, awaiting: [], reports: [] }));
      // 停止した定期の質問を次の依頼への返事として扱わない。
      if (run.routineResults?.[0]?.state === "waiting") {
        const qs = run.asks?.filter((a) => a.kind === "question" && (a.state === "held" || a.state === "shown")) ?? [];
        if (qs.length) run = removeAsks(run, new Set(qs.map((a) => a.id)));
      }
      run = pausePending(run, office, input.at, locale);
      // 予算で止めた：まだ渡していない答えは自動で渡さない（質問への答えは止めた指示に残し、本人が選んで送り直す）
      if (input.budget) run = parkAnswers(run, office, input.at, locale);
      let text = t("engine.stopped");
      if (input.budget && run.usage.tokenBudget) {
        const used = totalTokens(run.usage);
        text = t("budget.stopped", { limit: run.usage.tokenBudget.toLocaleString(locale), used: used.toLocaleString(locale) });
        run = { ...run, usage: { ...run.usage, budgetStopped: true } };
        run = pushNotice(office, run, lead.id, text, input.at);
      }
      run = pushLog(run, { kind: "system", staffId: null, text, at: input.at });
      return { run: settle(run, input.at), effects };
    }

    case "agent": {
      const who = office.staff.find((s) => s.id === input.staffId);
      const rt = run.staff[input.staffId];
      if (!who || !rt) return { run, effects };
      const ev = input.ev;
      if (rt.compaction) {
        // 途中に引用された文章は依頼・返答・操作指示のどれにも使わない。
        if (ev.kind==="assistant_text" || ev.kind==="tool_use" || ev.kind==="tool_result") return {run,effects};
        if (ev.kind==="permission_request") {
          effects.push({t:"permission",staffId:who.id,requestId:ev.request_id,allow:false});
          return {run,effects};
        }
      }
      switch (ev.kind) {
        case "steer_ready": {
          if (who.provider !== "codex" || rt.status !== "working" || !rt.started ||
              rt.compaction || rt.steerTurn || !/^[a-zA-Z0-9_.-]{1,128}$/.test(ev.turn)) return { run, effects };
          return { run: setStaff(run, who.id, { steerTurn: ev.turn }), effects };
        }
        case "provider_tasks": {
          if (who.provider !== "claude" || !rt.started || rt.compaction) return { run, effects };
          const providerTasks = currentTasks(rt.providerTasks, ev.tasks);
          if (!rt.providerTasks && !providerTasks) return { run, effects };
          run = setStaff(run, who.id, { providerTasks, activityAt: input.at });
          return { run, effects };
        }
        case "context_compacted": {
          if (rt.status!=="working") return {run,effects};
          run=setStaff(run,who.id,{context:undefined,latestInput:undefined,contextSize:undefined,activityAt:input.at,
            ...(rt.compaction && { compaction:{...rt.compaction,confirmed:true} })});
          return {run,effects};
        }
        case "ready":
          return { run, effects };
        case "cli_session_id":
          run = setStaff(run, who.id, { cliSessionId: ev.cli_session_id, onThisPc: ev.on_this_pc,
            ...(rt.cliSessionId !== ev.cli_session_id ? { context: undefined, latestInput: undefined, contextSize: undefined } : {}) });
          return { run, effects };
        case "resume_lost": {
          // 仕事は新しい会話で続くので、状態は変えない。前の番号は捨てる。新しい番号はこの後に届く（始められなければ、次の依頼は新しい会話になる）。
          run = setStaff(run, who.id, { cliSessionId: null, context: undefined, latestInput: undefined, contextSize: undefined });
          return { run: noteStart(office, run, who, input.at, t("engine.resumeLost", { name: agentName(office, who) })), effects };
        }
        case "assistant_text": {
          if (rt.status !== "working") return { run, effects };
          // 本文・道具のあとに使用量が届く。届かなければ前の使用量で長さを判断しない。
          run = setStaff(run, who.id, { before: undefined, latestInput: undefined, denied: undefined, activityAt: input.at, draft: rt.draft + ev.text, bubble: who.lead ? t("engine.replying") : t("engine.reporting"), turnAt: rt.turnAt ?? input.at });
          return { run, effects };
        }
        case "tool_use": {
          if (rt.status !== "working" && rt.status !== "waiting") return { run, effects };
          const tools = { ...rt.tools, [ev.tool_use_id]: { name: ev.tool_name, input: ev.tool_input ?? {}, done: false, error: false, note: explanation(rt.draft) } };
          const bubble = describeOfficeTool(ev.tool_name, ev.tool_input ?? {}, locale);
          // 説明は道具に付けて畳む。報告・返事には最後の道具の後の文だけを使う。
          // （2026-11-21 本物の Claude Code で実測：途中の文が報告の頭に混ざった）
          run = setStaff(run, who.id, { activityAt: input.at, before: undefined, tools, bubble, latestInput: undefined, draft: "", turnAt: rt.turnAt ?? input.at,
            carried: carryDelegations(who, rt) });
          return { run, effects };
        }
        case "tool_result": {
          const t = rt.tools[ev.tool_use_id];
          if (!t) return { run, effects };
          const result = resultText(ev.content);
          const tools = { ...rt.tools, [ev.tool_use_id]: { ...t, done: true, error: ev.is_error,
            result: result.slice(0, 4000), diagnostic: ev.is_error ? failureDetail(result) : undefined } };
          run = setStaff(run, who.id, { tools, activityAt: input.at });
          return { run, effects };
        }
        case "rate_limit": {
          const at = ev.source === "codex" ? ev.observed_at : input.at;
          const owner = rt.turnSource ?? who;
          if (owner.provider !== (ev.source ?? "claude") || owner.cliProfile !== who.cliProfile || !at ||
              at > input.at || ev.resets_at * 1000 <= input.at) return { run, effects };
          const sample = { source: ev.source, cliProfile:owner.cliProfile, at, window: ev.window, utilization: ev.utilization, resetsAt: ev.resets_at * 1000 };
          return { run: { ...run, limits: readLimits([...(run.limits ?? []), sample]) }, effects };
        }
        case "usage_delta": {
          if (rt.status !== "working" && rt.status !== "waiting") return { run, effects };
          // 実況の途中の数字は同じターンの中で増えていく。大きいほうを採る
          const inTok = (ev.input_tokens ?? 0) + (ev.cache_read_tokens ?? 0) + (ev.cache_creation_tokens ?? 0);
          const outTok = ev.output_tokens ?? 0;
          const addIn = Math.max(0, inTok - rt.turnIn);
          const addOut = Math.max(0, outTok - rt.turnOut);
          run = setStaff(run, who.id, {
            inputTokens: rt.inputTokens + addIn,
            outputTokens: rt.outputTokens + addOut,
            latestInput: who.lead && rt.turnSource?.provider === "claude" ? lastMessageInput(ev) : undefined,
            latestCacheMinutes: ev.cache_ttl_minutes === 5 || ev.cache_ttl_minutes === 60 ? ev.cache_ttl_minutes : undefined,
            turnIn: Math.max(rt.turnIn, inTok),
            turnOut: Math.max(rt.turnOut, outTok),
          });
          run = { ...run, usage: { ...run.usage, inputTokens: run.usage.inputTokens + addIn, outputTokens: run.usage.outputTokens + addOut } };
          if (reachedBudget(run.usage)) return { run, effects, budgetStop: true };
          return { run, effects };
        }
        case "permission_request": {
          // 止めたあと・終わったあとに遅れて届いた許可の求めは受けない（答える相手がもういない）
          if (rt.status !== "working" && rt.status !== "waiting") return { run, effects };
          const at = input.at;
          const mcp = ev.tool_name.startsWith("mcp__");
          const codexCall = mcp && who.provider === "codex";
          if (codexCall && !canReviewArguments(office, ev.input)) {
            effects.push({t:"permission",staffId:who.id,requestId:ev.request_id,allow:false});
            return {run:pushNotice(office,run,who.id,t("engine.mcpWithheld"),at),effects};
          }
          if (ev.tool_name === "AskUserQuestion") {
            const questions = providerQuestions(ev.input,who.provider);
            if (!questions) {
              effects.push({t:"permission",staffId:who.id,requestId:ev.request_id,allow:false});
              return {run:pushNotice(office,run,who.id,t("providerQuestion.unavailable"),at),effects};
            }
            const text = t("providerQuestion.title",{name:agentName(office,who)});
            const id = uid("p",at);
            run = { ...run, permissions:[...run.permissions,{id,staffId:who.id,requestId:ev.request_id,
              toolName:ev.tool_name,questions,text,at}] };
            run = setStaff(run,who.id,{status:"waiting",bubble:t("boss.question")});
            run = pushNotice(office,run,who.id,text,at);
            effects.push({ t:"attention",staffId:who.id,title:text,body:t("providerQuestion.hint"),
              ask:{tag:`perm:${id}`,actions:[{id:"open",label:t("notify.openFull")}]} });
            return {run:settle(run,at),effects};
          }
          // 計画中に書き込みや計画終了を求められても実装へ移らない。
          if (rt.planning && !["Read", "Glob", "Grep"].includes(ev.tool_name) && !asksToLeave(ev.tool_name)) {
            effects.push({ t: "permission", staffId: who.id, requestId: ev.request_id, allow: false });
            return { run, effects };
          }
          if (autoLevelOf(office) !== "ask" && !manualPermission(run, who, ev.request_id)) {
            // 最後まで自動で進める設定：聞かずに通す（何を通したかは記録に残す）
            const what = autoLogText(describeAsk(ev.tool_name, ev.input, locale, AUTO_LOG_TEXT_MAX).text, ev.tool_name, locale, { input: ev.input });
            effects.push({ t: "permission", staffId: who.id, requestId: ev.request_id, allow: true });
            run = pushAutoLog(office, run, who.id, what, at);
            run = pushNotice(office, run, who.id, t("engine.autoAllowed", { name: agentName(office, who), text: clip(what, NOTIFY_BODY) }), at);
            return { run, effects };
          }
          const askId = uid("p", at);
          const asked = describeAsk(ev.tool_name, ev.input, locale, codexCall ? 64_000 : undefined);
          if (codexCall && asked.cut > 0) {
            effects.push({t:"permission",staffId:who.id,requestId:ev.request_id,allow:false});
            return {run:pushNotice(office,run,who.id,t("engine.mcpWithheld"),at),effects};
          }
          run = {
            ...run,
            permissions: [
              ...run.permissions,
              { id: askId, staffId: who.id, requestId: ev.request_id, toolName: ev.tool_name, text: asked.text, at,
                ...(asked.cut === 0 ? { complete: true as const } : {}),
                // 札の文は切り詰めることがあるので、鍵らしい文字の有無は引数の全体で決めておく（自動に切り替えて通したときの記録に使う）
                ...(argumentsPrivate(ev.tool_name, ev.input) ? { private: true as const } : {}) },
            ],
          };
          run = setStaff(run, who.id, { status: "waiting", bubble: t("engine.permission") });
          run = pushNotice(office, run, who.id, t("engine.permissionNotice", { name: agentName(office, who) }), at);
          effects.push({
            t: "attention", staffId: who.id,
            title: t("engine.permissionNotice", { name: agentName(office, who) }),
            body: mcp ? t("notify.openFull") : clip(asked.text, NOTIFY_BODY),
            // 通知に入りきらない長い操作は、通知から直接は許可させない（見えていない後ろの部分まで通してしまうため）。開いて全部読んでもらう
            ask: { tag: `perm:${askId}`, actions: !mcp && fitsNotification(asked) ? [{ id: "allow", label: t("perm.allow") }, { id: "deny", label: t("perm.deny") }] : [{ id: "open", label: t("notify.openFull") }] },
          });
          return { run: settle(run, at), effects };
        }
        case "error": {
          run = pushNotice(office, run, who.id, t("engine.staffStopped", { name: agentName(office, who) }), input.at);
          run = failStaff(run, office, who.id, agentFailure(ev.message, locale) ?? clip(ev.message, 300), input.at, effects, locale, undefined, failureKind(ev.message));
          return { run: settle(run, input.at), effects };
        }
        case "notice": {
          const text = markText(ev.code, locale);
          if (!text) return { run, effects };
          // 会話を PC の外へ送ることは、担当に任せた仕事でも中心の会話に出す
          if (asksToLeave(ev.code)) return { run: noteStart(office, run, who, input.at, text), effects };
          run = who.lead ? pushLog(run, { kind: "system", staffId: null, text, at: input.at })
            : pushThread(office, run, who, "system", text, input.at);
          return { run, effects };
        }
        case "result": {
          if (!acceptsResult(run, who.id, ev.subtype)) return { run, effects };
          // 最終集計を優先し、途中ですでに数えた分は二重に足さない。
          const source = rt.turnSource ?? who;
          const claude = source.provider === "claude"
            ? claudeCounts(rt.cliSessionId, rt.claudeBaseline, ev.usage, ev.cost_usd) : undefined;
          const raw = claude ? claude.raw : ev.usage;
          const totals = resultTokens(raw);
          const inTok = Math.max(rt.turnIn, totals.input);
          const outTok = Math.max(rt.turnOut, totals.output);
          const addIn = inTok - rt.turnIn;
          const addOut = outTok - rt.turnOut;
          const detail = usageDetail(source, raw, inTok, outTok);
          // 別モデルの仕事が含まれる可能性がある。全量に中心のモデルの単価を掛けない。
          if (claude?.extra) { delete detail.model; delete detail.selection; }
          const add = (totals: OfficeRun["usage"] | StaffRuntime) => ({
            inputTokens: totals.inputTokens + addIn, outputTokens: totals.outputTokens + addOut,
            ...(detail.unsplit ? { unsplitTokens: (totals.unsplitTokens ?? 0) + detail.unsplit } : {}),
          });
          const contextSize = ev.subtype==="success" && rt.cliSessionId && !rt.compaction
            ? lastContext(source.provider,ev.usage,rt.latestInput) : undefined;
          run = setStaff(run, who.id, { ...add(rt), contextSize, ...(claude && { claudeBaseline: claude.next }) });
          run = {
            ...run,
            history: appendUsage(run.history, input.at, inTok, outTok, claude ? claude.reported : ev.cost_usd, detail, keep),
            usage: { ...run.usage, ...add(run.usage) },
          };
          if (reachedBudget(run.usage)) return { run, effects, budgetStop: true };
          if (rt.compaction && !failedResult(run,who.id,ev.subtype)) {
            const message=t(rt.compaction.confirmed?"compact.done":"compact.uncertain");
            run=setStaff(run,who.id,{...clearTurn(),status:rt.compaction.previous,bubble:null});
            run=pushLog(run,{kind:"system",staffId:who.id,text:message,at:input.at});
            return {run:settle(run,input.at),effects};
          }
          // 失敗で終わった返事は、できあがった報告として扱わない（途中の文に書かれた合図も実行しない）
          if (failedResult(run, who.id, ev.subtype)) {
            run = pushNotice(office, run, who.id, t("engine.staffStopped", { name: agentName(office, who) }), input.at);
            const failure = failureKind(ev.subtype);
            // 止めた後の画面に、枠が戻る時刻の案内が出るときは、使い切ったことを会話で繰り返さない
            const limitShown = who.lead && failure === "limit" &&
              noticeUntil(office, settle(failStaff(run, office, who.id, "", input.at, [], locale), input.at), input.at) > 0;
            const known = agentFailure(ev.subtype, locale, limitShown);
            run = failStaff(run, office, who.id, known ?? `AI が失敗を返して止まりました（${clip(ev.subtype, 60)}）`, input.at, effects, locale, known ?? resultError(ev.subtype, locale), failure,
              // Claude の失敗は、途中まで届いた返事も残す（書かれた合図は実行しない）
              ev.subtype.startsWith("claude_error:"));
            return { run: settle(run, input.at), effects };
          }
          // 断られて止まった返事は途中の文。書かれた合図は実行しない
          const stopped = rt.denied && ev.subtype === "interrupted";
          if (!stopped && ev.subtype === "success" && needsProviderResult(rt)) {
            // 裏の処理を始めた返事は途中の記録。次の結果まで委任・完了・自動送りを進めない。
            run = keepUnfinished(run, office, who, rt, input.at, locale);
            run = setStaff(run, who.id, { ...clearTurn(), before: undefined, turnAt: rt.turnAt,
              activityAt: input.at, turnSource: rt.turnSource, status: "working", bubble: t("providerTask.following"),
              carried: carryDelegations(who, rt), begun: rt.begun });
            return { run: settle(run, input.at), effects };
          }
          // 答えないまま残った許可は、もう相手に届かない
          if (stopped) run = { ...run, permissions: run.permissions.filter((p) => p.staffId !== who.id) };
          // 外へ送る前に断った依頼は、担当に届いていない。その担当あての直接の依頼の控えは取りまとめ役へ渡さない（担当が受け取る前の文）
          // 外すのは、その担当がいま頼まれている仕事の控えだけ（別の仕事に残した同じ担当あての控え・受け取り不明で戻した控えは残す）
          if (stopped && rt.unsent && !who.lead) {
            const home = jobOf(run, who.id);
            const inHome = (r: OfficeReport) => (home ? r.job === home.id : !r.job || !run.jobs?.length);
            run = { ...run, reports: run.reports.filter((r) => !(r.staffId === NOTE && r.directTo === who.id && !r.failed && !r.uncertain && inHome(r))) };
          }
          // どの AI で動くかは起動のときに決まる。外へ送るのを断ったあと、Ollama を起動して頼み直せるように、次は起動から始める。
          if (stopped && restartsAfterRefusal(who.provider, ev.subtype)) effects.push({ t: "stop", staffId: who.id });
          // 道具の前に預けた依頼も同じく届けない
          // 振り分けの合図を先に外してから途中の文にする（外したあとに別の合図の形が残っても、途中の文の処理で取り除く）
          run = setStaff(run, who.id, { before: undefined, ...(stopped ? { draft: stoppedDraft(rt.draft), carried: undefined } : {}) });
          // 許可を断って止まった取りまとめ役の番は返事を終えていない。返事の合図（振り分けの選択を含む）を実行する前に片づける
          if (stopped && who.lead) run = closeRefusedTurn(run, agentName(office, who), input.at, locale);
          const before = run.log;
          run = finishTurn(run, office, who, input.at, effects, locale, inTok+outTok+(detail.unsplit??0)>0 && ev.subtype==="success");
          if (who.lead) {
            const context = run.log !== before && run.log.at(-1)?.staffId === who.id
              ? contextSample(rt, run.log, input.at) : undefined;
            run = setStaff(run, who.id, { context });
          }
          return { run: settle(run, input.at), effects };
        }
      }
      return { run, effects };
    }
  }
  return { run, effects };
}

/** AIが途中で止まったときの後始末（依頼を受ける AIなら利用者に知らせ、AIなら報告として返す）。 */
function failStaff(run0: OfficeRun, office: Office, staffId: string, message: string, at: number, effects: OfficeEffect[], locale: Locale, displayMessage = message, failure?: FailureKind, keepDraft = false): OfficeRun {
  const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, locale, vars);
  let run = run0;
  const who = office.staff.find((s) => s.id === staffId);
  if (!who) return run;
  const rt = run.staff[staffId];
  if (who.lead && rt) {
    const plain = keepDraft ? unfinishedPlain(rt.draft) : "";
    const work = turnWork(rt, at, locale);
    if (plain || work) run = pushLog(run, { kind: "lead", agent: agentStamp(office, who), staffId, text: plain || t("engine.workRecord"), at, work, workOnly: !plain });
  }
  run = setStaff(run, staffId, { status: "idle", bubble: null, ...clearTurn(), started: false });
  // 止まった AI が出していた許可の求めは、もう答えられない
  run = { ...run, permissions: run.permissions.filter((p) => p.staffId !== staffId) };
  if (who.lead) {
    run = returnTurnNote(run);
    // 返事待ちの間の受け付けを使う会話では、取りまとめ役の1回の番の失敗（枠切れを含む）で、前から頼んでいた担当は止めない。
    // 止めるのは、失敗した番のうちに道具で始めた依頼だけ（全体の停止・会社の切り替え・開き直しは haltAll）。
    // 受け付けを使っていない会話でも、いまの仕事の報告を渡している番が止まったら、同じく報告を預かる（閉じると報告が消える）
    const keepOthers = keepsJobs(run) || (!!run.leadTurn?.delivered?.length && run.leadTurn.job === run.jobId);
    const before = new Set(run.leadTurn?.staff ?? []);
    const parkedNow = parkedStaff(run);
    const halted: string[] = [];
    let newJob: string | undefined;
    // 主会話が送信中に道具で始めた依頼を、親の失敗後に取り残さない。
    for (const id of run.awaiting) {
      const member = office.staff.find(s => !s.lead && s.id === id);
      const active = run.staff[id];
      if (!member || !active || run.reports.some(r => r.staffId === id && r.job === jobOf(run, id)?.id && !r.uncertain)) continue;
      if (keepOthers && (before.has(id) || parkedNow.has(id))) continue;
      halted.push(id);
      run = keepUnfinished(run, office, member, active, at, locale, true);
      run = endDelegation(run, id, "interrupted", at);
      run = setStaff(run, id, { status: "idle", started: false, bubble: null, ...clearTurn() });
      run = { ...run, permissions: run.permissions.filter(p => p.staffId !== id) };
      effects.push({ t: "stop", staffId: id });
    }
    if (keepOthers && halted.length) {
      // この番のうちに頼んで止めた依頼は、実行されたか分からない。同じ仕事の中では自動で頼み直さない
      // 番号の無い仕事（最初の番の失敗など）には番号を付ける（別の仕事の依頼まで止めないように）。
      // 付けるのは渡していた報告を戻したあと（戻すときに番の仕事と照合するため）
      // 受け付けを使っていない会話（報告を預かるためだけにこの扱いにした）では、番号を付けない（答えの受け取り方が変わる）
      // （受け取り不明の報告を見せ直している会話でも、受け付けを使っていなければ付けない）
      const job = run.leadTurn?.job ?? run.jobId ?? (run.parallel || run.jobs?.length ? (newJob = uid("job", at)) : undefined);
      // 同じ担当でも、別の仕事で止めた記録は上書きしない（仕事と担当の組で持つ）
      run = { ...run, heldDispatch: [...(run.heldDispatch ?? []).filter((h) => !(halted.includes(h.staff) && h.job === job)),
        ...halted.map((staff) => {
          // 止めた依頼の番号も持つ（利用者がその依頼を再開したときに、その記録だけを外す）
          const task = lastDelegation(run, staff)?.id;
          return { staff, at, ...(job ? { job } : {}), ...(task ? { task } : {}) };
        })].slice(-20) };
      // 止めた依頼の記録にも仕事の番号を付ける（担当は待ちから外すので、番号を付けるときの対象から漏れる。続きから頼むときの戻り先にする）
      if (job) run = stampTasks(run, job, run.heldDispatch!.filter((h) => h.job === job && halted.includes(h.staff)));
    }
    if (keepOthers) {
      // 渡していた報告は、取りまとめ役が受け取ったかを確かめられない（途中で止まった）。いまの仕事に戻し、自動では渡し直さない。
      // 利用者が次に話しかけたら、同じ作業を繰り返さないよう断りを付けて渡す。ほかの仕事・担当はそのまま続ける
      const n = run.leadTurn?.job === run.jobId ? run.leadTurn?.delivered?.length ?? 0 : 0;
      run = markStopping(restoreDelivered({ ...run, awaiting: run.awaiting.filter((id) => !halted.includes(id)) }, true), halted);
      if (newJob) run = ensureJobId(run, at, () => newJob!);
      run = { ...run, holdDelivery: true };
      run = setStaff(run, who.id, leadRest(run, locale));
      run = pushLog(run, { kind: "system", staffId: null, at, text: jobT(n ? "jobs.deliveryHeld" : "jobs.deliveryPaused", locale, { name: agentName(office, who), n }) });
    } else run = closeJobs(dropTurn({ ...run, awaiting: [], reports: [] }));
    run = pushLog(run, {
      kind: "system",
      staffId: null,
      // 種類の分かる失敗は、次にすることまで displayMessage に書いてある
      text: failure ? t("engine.staffStopped", { name: agentName(office, who) }) + "\n" + displayMessage
        : t("engine.failureDetail", { name: agentName(office, who), message: displayMessage }),
      at,
      ...(failure ? { failure } : {agentStopped:true as const}),
    });
    effects.push({ t: "attention", staffId: who.id, title: agentName(office, who) + " · " + t("engine.failed"), body: clip(displayMessage, 80) });
    return run;
  }
  if (rt) run = pushTools(run, office, who, withoutAsked(run, who.id, rt, locale), at, locale);
  if (keepDraft && rt?.draft.trim()) run = pushThread(office, run, who, "out", rt.draft, at);
  // 同じ失敗の知らせが続けて来ても、会話には1行だけ残す（間に依頼や返事が入れば、次の失敗は別の行）
  const lastLine = run.threads?.[staffId]?.at(-1);
  if (!(lastLine?.role === "system" && lastLine.text === threadText(displayMessage))) run = pushThread(office, run, who, "system", displayMessage, at);
  // 同じ人の失敗を2回数えない（止めた別の仕事に同じ担当の報告が残っていても、いまの仕事の失敗は届ける）
  const ownJob = jobOf(run, staffId)?.id;
  // 受け取り不明で戻した前の報告は数えない（同じ担当への新しい依頼の失敗を、報告として届ける）
  if (run.awaiting.includes(staffId) && !run.reports.some((r) => r.staffId === staffId && r.job === ownJob && !r.uncertain)) {
    run = endDelegation(run, staffId, rt?.denied ? "denied" : "failed", at);
    const job = ownJob;
    // 担当が依頼を受け取っていた印（返事の文・道具・出力があった）。添付つきの直接の依頼でも、受け取ったあとの失敗は届ける
    const received = !!rt && !rt.unsent && (!!rt.draft.trim() || Object.keys(rt.tools).length > 0 || rt.turnOut > 0);
    run = keepReport(run, { staffId, text: mayRelay(office, message) ? `作業の途中で止まりました。起きたこと: ${message}` : t("task.private"), files: [], failed: true,
      ...(job ? { job } : {}), ...(received ? { received: true as const } : {}) }, at);
    run = collectReports(run, office, at, effects, locale);
  }
  return run;
}

/**
 * 取りまとめ役へ渡す番を1つ選んで渡す（答え・報告の受け渡しはここ1か所）。
 * どの仕事かを確かめる質問への答えを先に。次に、いまの仕事、なければ止めて置いた仕事から、利用者の答えを待っておらず、
 * 回答済みの答えがあるか報告がそろった仕事を1件だけ選ぶ。渡す文は答えが先、報告がそろっていれば続けて報告。
 */
function collectReports(run0: OfficeRun, office: Office, at: number, effects: OfficeEffect[], locale: Locale, onlyCurrent = false): OfficeRun {
  const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, locale, vars);
  let run = run0;
  const lead = leadOf(office);
  if (!lead) return run;
  // 主会話がまだ道具を使っている場合は、返事の終了時まで結果を預かる。
  if (run.staff[lead.id]?.status === "working" || run.permissions.some(p => p.staffId === lead.id)) return run;
  // 取りまとめ役の番が失敗したあとは、利用者が話しかけるまで渡さない（受け取り不明の報告を勝手に渡し直さない）
  // （預かりの間に最後の報告が届いたら、取りまとめ役を待ちのままにしない＝定期実行を受け付ける）
  if (run.holdDelivery) return run.staff[lead.id]?.status === "waiting" && !waitsForBoss(run, lead.id) ? setStaff(run, lead.id, leadRest(run, locale)) : run;
  // 仕事に番号の無い会話（仕事が1つだけ）は、確認・答えを待つ間は報告を渡さない（答えの前に別の判断を進めない）
  if (bossBlocks(run)) return run;
  run = withReportIds(run, at);
  const busy = () => !!run.staff[lead.id]?.planning || !!run.staff[lead.id]?.compaction;
  const triage = onlyCurrent ? undefined : run.asks?.find((a) => a.state === "answered" && a.route === "triage");
  if (triage) return busy() ? run : deliverTriage(run, lead, triage, effects, locale);
  // 受け取り不明で戻した前の報告は、同じ担当への新しい依頼の報告として数えない
  const mineReady = () => {
    const mine = currentAwaiting(run), reports = currentReports(run);
    return (mine.length > 0 || reports.length > 0) && mine.every((id) => reports.some((r) => r.staffId === id && !r.uncertain));
  };
  let parkedJob = false;
  if (jobWaits(run, run.jobId) || (!mineReady() && !answersFor(run, run.jobId).length)) {
    // onlyCurrent：付け替えた仕事の知らせに、別の仕事の報告を混ぜない（その報告は次の番で1件ずつ渡す）
    // 利用者が話しかけるまで預かっている仕事（held）は、答えがあっても選ばない（預かりが解かれてから答えと報告を渡す）
    const ready = onlyCurrent ? undefined : run.jobs?.find((job) => isActive(job) && !job.held && !jobWaits(run, job.id) &&
      (jobReady(run, job) || answersFor(run, job.id).length > 0));
    if (!ready) {
      const got = new Set(currentReports(run).filter((r) => !r.uncertain).map((r) => r.staffId));
      const names = currentAwaiting(run).filter((id) => !got.has(id)).map((id) => agentName(office, office.staff.find((s) => s.id === id))).join(locale === "en" ? ", " : "・");
      if (names && !jobWaits(run, run.jobId)) run = setStaff(run, lead.id, { bubble: t("engine.waitingReports", { names }) });
      return run;
    }
    if (busy()) return run;
    // 止めて置いた仕事へ切り替えるだけ（版は進めない。その仕事の確認・質問の宛先はそのまま生きる）
    run = unpark(parkCurrent(run, at, () => uid("job", at)), ready);
    parkedJob = true;
  }
  const ready = answersFor(run, run.jobId);
  const mineNow = currentReports(run);
  // お客さんの相談が関わる物は、1つの番に1件の相談の分だけ渡す：別の相談の答え・報告は、次の番で渡す
  const answers = oneMatter(run, ready);
  const later = answers.length < ready.length || !sameMatter(run, answers, mineNow);
  // 受け取り不明で戻した前の報告は、同じ担当の新しい報告が届くまで待つ理由を消さない（新しい報告を取りこぼさない）
  const got = new Set(mineNow.filter((r) => !r.uncertain).map((r) => r.staffId));
  const remaining = currentAwaiting(run).filter((id) => !got.has(id));
  // 担当の報告が1件も無い直接の依頼の控え（担当が受け取る前に止まった依頼を、止めて置いた仕事から付け替えたときなど）は、
  // 取りまとめ役へ渡さない。利用者が担当に頼んだ文を、担当の報告なしに別の AI へ送らない。控えはここで外す
  // （残すと、渡さない控えが直接の依頼の受け付けを止め続ける）
  const orphanNote = !remaining.length && mineNow.length > 0 && mineNow.every((r) => r.staffId === NOTE);
  const complete = !later && !remaining.length && mineNow.length > 0 && !orphanNote;
  if (!answers.length) {
    if (remaining.length) {
      const names = remaining.map((id) => agentName(office, office.staff.find((s) => s.id === id))).join(locale === "en" ? ", " : "・");
      return setStaff(run, lead.id, { bubble: t("engine.waitingReports", { names }) });
    }
    if (!mineNow.length) return run;
  }
  // 直接の依頼の控え（failed なし）は、宛先の担当がこの仕事で報告（作業の途中で止まった報告を含む）を返したときだけ渡す。
  // 宛先の分からない控え（前の版）や、宛先の担当がまだ報告していない控えは渡さない（報告と一緒に外す）。
  // アプリの知らせ（failed。宛先の分からない依頼を送らなかったこと）は、利用者の文を含まないのでそのまま渡す
  const sentNotes = mineNow.filter((r) => r.staffId === NOTE && (r.failed || (!!r.directTo && mineNow.some((x) => x.staffId === r.directTo))));
  const note = sentNotes.map((r) => mayRelay(office, r.text) ? r.text : t("task.private")).join("\n\n");
  // いまの仕事の担当と報告だけを外す（止めて置いた仕事の待ちと報告は残す）
  const parked = parkedStaff(run);
  const clearMine = (r: OfficeRun): OfficeRun => r.jobs?.length
    ? { ...r, awaiting: r.awaiting.filter((id) => parked.has(id)), reports: r.reports.filter((x) => x.job) }
    : { ...r, awaiting: [], reports: [] };
  if (orphanNote) {
    // 添付つきの依頼だったら、今までどおり転送を止めたことを会話に残す
    const attachedNote = mineNow.some((r) => r.directAttachment);
    run = clearMine(run);
    if (!answers.length) {
      run = setStaff(run, lead.id, leadRest(run, locale));
      return attachedNote ? pushLog(run, { kind: "system", staffId: null, text: t("attach.noReport"), at }) : run;
    }
  }
  // 添付を確認できなかった依頼や、担当を外した後の依頼を、依頼を受ける AIが本文だけで進めないようにする。
  // 担当が受け取ったあとに途中で止まった報告（received）は届ける（受け取った依頼の結果を消さない）
  if (!answers.length && mineNow.some((r) => r.staffId === NOTE && r.directAttachment) &&
      !mineNow.some((r) => r.staffId !== NOTE && (!r.failed || r.received))) {
    run = setStaff(run, lead.id, { status: "idle", task: null, bubble: null });
    run = clearMine(run);
    return pushLog(run, { kind: "system", staffId: null, text: t("attach.noReport"), at });
  }
  // ほかにも仕事が開いているときは、どの仕事の答え・報告かを前に置く（別の仕事を完了にしないように）
  const others = parkedJob || !!run.jobs?.some(isActive);
  const title = aiJobTitle(run.usage.title, run.usage.titleDirect);
  const parts: string[] = [];
  let before: string | undefined;
  if (answers.length === 1) {
    // 1件だけの答えは本文を利用者の文のまま渡し、知らせは前に添える（本文の照合・利用者の発言の扱いを変えない）
    before = [others ? jobAnswerHeader(title) : "", answers[0].note ?? ""].filter(Boolean).join("\n\n") || undefined;
    parts.push(answers[0].answer ?? "");
  } else if (answers.length) {
    parts.push([others ? jobAnswerHeader(title) : "", ...answers.map((a) => [a.note, askAnswerNote(a.kind, canQuote(office, a.text) ? clip(a.text, 200) : "…"), a.answer].filter(Boolean).join("\n"))]
      .filter(Boolean).join("\n\n"));
  }
  if (complete) parts.push((others ? jobReportHeader(title) + "\n\n" : "") + reportsText(office, mineNow, note));
  const ids = answers.map((a) => a.id), autoIds = answers.filter((a) => a.auto).map((a) => a.id);
  if (ids.length) {
    const sending = new Set(ids);
    run = { ...run, asks: run.asks!.map((a) => (sending.has(a.id) ? { ...a, state: "sending" as const } : a)),
      turnPlan: { ...run.turnPlan, answers: [...(run.turnPlan?.answers ?? []), ...ids] } };
  }
  // この番に渡した報告（番が失敗・停止したら、止めた仕事の報告として残す）
  // 渡さなかった控え（宛先の担当の報告が無いもの）は記録しない（番が失敗して戻すときに、渡していない控えを未配信へ戻さない）
  if (complete) run = clearMine({ ...run, turnPlan: { ...run.turnPlan, delivered: mineNow.filter((r) => r.staffId !== NOTE || sentNotes.includes(r)) } });
  run = setStaff(run, lead.id, { status: "working", bubble: t(complete ? "engine.readingReports" : "engine.thinking"), ...clearTurn() });
  if (parkedJob) run = setStaff(run, lead.id, { task: run.usage.title ? clip(run.usage.title, 28) : run.staff[lead.id]?.task ?? null });
  effects.push({ t: "send", staffId: lead.id, text: parts.join("\n\n"), ...(before ? { before } : {}),
    ...(ids.length ? { answers: ids } : {}), ...(autoIds.length ? { auto: { kind: "asks" as const, ids: autoIds } } : {}) });
  return run;
}

/**
 * 取りまとめ役へ渡す報告の文。受け取り不明で戻した報告にだけ「再提示」を付け、やり直さないよう断る
 * （どの経路で渡しても同じ組み立てにする。新しい報告まで「前に渡した」と読ませない）。
 */
function reportsText(office: Office, reports: OfficeReport[], note = ""): string {
  const body = reportsMessage(reports.filter((r) => r.staffId !== NOTE).map((r) => ({
    name: agentName(office, office.staff.find((s) => s.id === r.staffId)),
    text: r.text,
    files: r.files,
    failed: r.failed,
    questionTo: r.questionTo,
    ...(r.uncertain ? { retry: true } : {}),
  })), note);
  return (reports.some((r) => r.uncertain) ? deliveryRetryNote() + "\n\n" : "") + body;
}

/** 記録だけを確定し、次の依頼や確認への返事は進めない。 */
function recordFinishedTurn(run: OfficeRun, office: Office, who: Staff, rt: StaffRuntime, at: number, locale: Locale) {
  const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, locale, vars);
  const arts = rt.planning ? [] : collectArtifacts(toolBlocks(rt), office.workspace);
  const draft = rt.draft;
  run = setStaff(run, who.id, { ...clearTurn(), turns: rt.turns + 1, said: clip(parseLeadDirectives(draft).plain.replace(/[#*`>|_]/g, "").replace(/^[①-⑩\d.．、\s]+/, ""), 38) || null });
  run = {
    ...run,
    usage: { ...run.usage, leadTurns: run.usage.leadTurns + (who.lead ? 1 : 0), staffTurns: run.usage.staffTurns + (who.lead ? 0 : 1) },
  };
  if (arts.length > 0) {
    // どの仕事の成果物か（止めて置いた仕事の担当ならその仕事、ほかはいまの仕事）
    const job = run.jobs?.find((j) => isActive(j) && j.staff.includes(who.id))?.id ?? run.jobId;
    run = {
      ...run,
      deliveries: [...arts.map((a) => ({ id: uid("d", at), staffId: who.id, agent: agentStamp(office, who), artifact: a, at,
        ...(job ? { job } : {}) })).reverse(), ...run.deliveries].slice(0, MAX_DELIVERIES),
    };
    run = pushNotice(office, run, who.id, t("engine.delivered", { name: agentName(office, who), file: arts[arts.length - 1].name, more: arts.length > 1 ? t("engine.moreFiles", { n: arts.length - 1 }) : "" }), at);
  }
  return { run, arts };
}

/** job：新しい依頼は仕事名を付け替える（無ければ消す）。続きから再開するときは渡さず、前の仕事名を残す。 */
function startDelegation(office: Office, initial: OfficeRun, lead: Staff, member: Staff, text: string,
    at: number, effects: OfficeEffect[], locale: Locale, previous?: string, limits: TaskLimits = {},
    job?: { name?: string }): OfficeRun {
  const name = agentName(office, lead);
  let run = setStaff(initial, member.id, { status: "working", bubble: officeT("engine.received", locale, { lead: name }), task: clip(text, 28), ...clearTurn(),
    ...(job ? { job: cleanJobName(job.name) } : {}) });
  run = pushNotice(office, run, member.id, officeT("engine.delegated", locale, { lead: name, name: agentName(office, member) }), at, lead);
  run = pushThread(office, run, member, "in", text, at, lead);
  run = beginDelegation(office, run, member, previous, limits);
  const resume = previous ? "前の試行が途中で止まりました。まず現在の状態を確認し、済んだ操作を繰り返さず、残りから進めてください。確認できないときは質問してください。\n" : "";
  effects.push({ t: "send", staffId: member.id, text: delegationMessage(office, lead, taskDirection(limits.role) + resume + text) });
  return run;
}

/**
 * 道具より前に書かれた依頼の合図を、返事の終わりまで控えておく。送るのは最後の道具の後の文の依頼だけで、
 * 控えた依頼は送らない（後で取り消した・宛先を直した依頼を誤って送らないため）。最後の文で書き直されなかった
 * 依頼は、送っていないことを画面と取りまとめ役に伝える（2026-12-20 実際の会話：依頼を書いた直後に道具を使い、
 * 依頼は誰にも届かず、取りまとめ役は「いま見てもらっています」と答え、画面は「完了」だった）。
 * 囲みの中の例は読まない。計画だけの返事・会話を短くしている間は控えない。
 */
function carryDelegations(who: Staff, rt: StaffRuntime) {
  if (!who.lead || rt.planning || rt.compaction) return rt.carried;
  const found = parseLeadDirectives(rt.draft).delegations;
  if (found.length === 0) return rt.carried;
  const kept = [...(rt.carried ?? [])];
  for (const g of found) if (!kept.some((x) => x.to === g.to && x.text === g.text)) kept.push(g);
  return kept;
}

/** 利用者が書いた・選んだ文を取りまとめ役へ渡す送信か（【利用者から】で始まり、定期実行・完全自動の代わりの返事ではない）。 */
export function fromUser(e: { text: string; auto?: unknown }, routine: boolean) {
  return !routine && !e.auto && e.text.startsWith(USER_MARK);
}

/** 取りまとめ役のこの返事のうちに、道具（delegate_task・task_resume）で実際に始まった依頼の印（宛先の番号と本文）。 */
function begunKey(staffId: string, text: string) {
  return `${staffId}\u0000${text.trim()}`;
}

/**
 * 取りまとめ役へ送る文に、アプリが確かめた事実を添える。画面の記録には出さない。
 * - 送っていない依頼の知らせ（あれば頭に1回だけ）
 * - 利用者の発言には、ほかの AI への最後の依頼の状態（記録の無いことを「作業中」と答えないため）
 */
function withLeadFacts(run: OfficeRun, effects: OfficeEffect[], office: Office, lead: Staff, routine: boolean, locale: Locale = "ja"): { run: OfficeRun; effects: OfficeEffect[]; jobNote?: string } {
  if (!effects.some((e) => e.t === "send" && e.staffId === lead.id)) return { run, effects };
  // 添えた仕事の知らせ。番の記録に持たせ、番が送れなかったら戻す（restoreDelivered）
  let jobNote: string | undefined;
  // 本文は変えない（送る前の照合＝添付・共有・再開は利用者の原文で行う）。添える事実は別の欄に置き、送る直前につなぐ。
  const out = effects.map((e) => {
    if (e.t !== "send" || e.staffId !== lead.id) return e;
    let before = e.before;
    let after = e.after;
    if (run.unsentNote) {
      // 答えの頭の知らせ（どの仕事の答えか・質問と同じ返事の依頼を送っていない）を消さず、前に足す
      before = [run.unsentNote, before].filter(Boolean).join("\n\n");
      run = { ...run, unsentNote: undefined, unsentAsked: true };
    }
    // 別の仕事で手がふさがっていて渡さなかった依頼・利用者が取り消した仕事（1回だけ）
    if (run.busyNote) {
      before = [before, run.busyNote].filter(Boolean).join("\n\n");
      run = { ...run, busyNote: undefined };
    }
    if (run.jobNote) {
      before = [before, run.jobNote].filter(Boolean).join("\n\n");
      jobNote = run.jobNote;
      run = { ...run, jobNote: undefined };
    }
    // どの仕事への指示かを選んでもらう番には、候補の一覧と選び方を添える（題と担当の名前だけ。本文は送らない）
    const choices = run.turnPlan?.choices;
    if (choices?.length) {
      const rows = jobRows(run, office, choices);
      if (rows.length) after = jobsChoiceNote(rows);
    }
    // 利用者の発言・確認への答えから始まる文だけ（相談の引用に含まれる印・定期実行・完全自動の代わりの返事では添えない）
    const user = fromUser(e, routine);
    if (user) {
      const rows = office.staff.flatMap((s) => {
        const row = s.lead ? null : lastDelegation(run, s.id);
        return row ? [{ name: agentName(office, s), state: row.delegation.state, at: row.delegation.changedAt }] : [];
      }).sort((a, b) => b.at - a.at).slice(0, 8);
      after = [delegationStateNote(rows) || undefined, after].filter(Boolean).join("\n\n") || undefined;
    }
    return before || after ? { ...e, ...(before && { before }), ...(after && { after }) } : e;
  });
  return { run, effects: out, ...(jobNote ? { jobNote } : {}) };
}

/**
 * 送っていない依頼＝控えた依頼のうち、最後の文で同じ宛先・同じ本文に書き直されず、この返事のうちに道具
 * （delegate_task）でも始まっていないもの。ほかの AI の報告を待っている間は最後の文の依頼も実行しないので、それも数える。
 * 時刻では比べない（道具の出来事と依頼の受け付けの届く順は前後する・時計は戻る）。
 * 同じ宛先への別の依頼や書き直しも、送ったかは取りまとめ役にしか分からないので知らせる。
 */
function unsentList(run: OfficeRun, office: Office, rt: StaffRuntime, last: ReturnType<typeof parseLeadDirectives>["delegations"], held = false) {
  const key = (to: string, text: string) => begunKey(findStaffByAddress(office, to)?.id ?? to, text);
  // held＝どの仕事かを確かめる質問の番。最後の依頼も道具の前の依頼も送らない（全部その質問に結び付ける）
  const waiting = held || currentAwaiting(run).length > 0;
  const sent = new Set([...(waiting ? [] : last.map((g) => key(g.to, g.text))), ...(rt.begun ?? [])]);
  const items = [...(rt.carried ?? []), ...(waiting ? last : [])];
  const out: { name: string; text: string }[] = [];
  const seen = new Set<string>();
  for (const g of items) {
    const k = key(g.to, g.text);
    if (sent.has(k) || seen.has(k)) continue;
    seen.add(k);
    const staff = findStaffByAddress(office, g.to);
    out.push({ name: staff ? agentName(office, staff) : g.to, text: g.text });
  }
  return out;
}

/** 送っていない依頼を、取りまとめ役が手の空いたときに1回だけ確かめてもらう。2回目は画面に残すだけ。 */
function askAboutUnsent(run: OfficeRun, lead: Staff, effects: OfficeEffect[], locale: Locale): OfficeRun | null {
  const note = run.unsentNote;
  if (!note) return null;
  if (run.unsentAsked || currentAwaiting(run).length || run.approval || waitingForBoss(run) || run.pending?.length) return null;
  run = { ...run, unsentNote: undefined, unsentAsked: true, turnPlan: { ...run.turnPlan, follows: true } };
  run = setStaff(run, lead.id, { status: "working", bubble: officeT("engine.thinking", locale), ...clearTurn() });
  effects.push({ t: "send", staffId: lead.id, text: note });
  return run;
}

/** 1回の返事（ターン）が終わったとき。 */
/** 合図を実行しない返事も、利用者に見える文と作業の記録は残す。 */
function keepLeadText(run: OfficeRun, office: Office, who: Staff, rt: StaffRuntime, text: string, at: number, locale: Locale): OfficeRun {
  const work = turnWork(rt, at, locale);
  return text || work ? pushLog(run, { kind: "lead", agent: agentStamp(office, who), staffId: who.id,
    text: text || officeT("engine.workRecord", locale), at, work, workOnly: !text }) : run;
}

/**
 * 取りまとめ役が選んだ仕事へ振り分ける。番号は、この番を送ったときの一覧（turn.choices）とだけ照合する。
 * handled=false：いまの仕事への指示なので、この返事の合図をそのまま実行する。
 */
function routeChoice(run: OfficeRun, office: Office, who: Staff, rt: StaffRuntime, turn: LeadTurn, choice: JobChoice, said: string,
    fresh: ReadonlySet<string>, at: number, effects: OfficeEffect[], locale: Locale): { run: OfficeRun; handled: boolean; note?: string } {
  const id = turn.choices?.[choice.n - 1];
  const parked = id === undefined ? undefined : run.jobs?.find((j) => j.id === id && j.state !== "cancelled" && !stopPending(run, j));
  const current = id !== undefined && id === run.jobId;
  const plain = () => keepLeadText(run, office, who, rt, parseLeadDirectives(said).plain, at, locale);
  // 選べない番号・取り消しの返事に書かれた確認・質問は、どの仕事のものか決められない（OK・答えを受け付けない記録にする）
  const loose = (r: OfficeRun) => recordAsks(r, office, who, parseLeadDirectives(said), "unassigned", turn, at, locale).run;
  if (!current && !parked) {
    run = noteDroppedDelegations(loose(plain()), office, who, rt, said, at, locale);
    run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.badChoice", locale, { name: agentName(office, who) }) });
    return { run: collectReports(setStaff(run, who.id, leadRest(run, locale)), office, at, effects, locale), handled: true };
  }
  const raw = current ? run.usage.title : parked?.title;
  const rawDirect = current ? run.usage.titleDirect : parked?.titleDirect;
  if (choice.intent === "cancel") {
    run = noteDroppedDelegations(loose(plain()), office, who, rt, said, at, locale);
    run = cancelAndStop(run, office, id!, at, effects, locale, "lead");
    return { run: collectReports(setStaff(run, who.id, leadRest(run, locale)), office, at, effects, locale), handled: true };
  }
  if (current) {
    return { run: pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.routed", locale, { name: agentName(office, who), title: jobLabel(raw, locale) }) }), handled: false };
  }
  // 止めて置いた仕事・止めた仕事への指示：対象を付け替えて、その仕事の続きとして進めてもらう。
  // 同じ仕事へ戻るだけ（止めて置いた動いている仕事を選び、この返事に担当への依頼・確認が無く、この番に道具で頼んだ担当もいない）なら
  // 版を進めない：その仕事の回答済みでまだ渡していない答えは、元の仕事・版のまま一度だけ渡す（止めた指示へ落とさない）。
  // 内容・担当・権限を変える付け替え（依頼・確認を書いた・道具で頼んだ）と、止めた仕事の再開は版を進め、前の版への答えは渡さない
  const directives = parseLeadDirectives(said);
  const sameWork = !!parked && isActive(parked) && fresh.size === 0 && !directives.delegations.length && !directives.approvals.length;
  // 付け替えた仕事について利用者に質問しているなら、付け替えだけして質問を出す（続きは利用者の答えのあと。付け替えたことは次の番の頭で伝える）
  if (directives.question) {
    run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.routed", locale, { name: agentName(office, who), title: jobLabel(raw, locale) }) });
    run = parkCurrent(run, at, () => uid("job", at), fresh);
    run = unpark(run, run.jobs!.find((j) => j.id === id)!, !sameWork);
    // 付け替えの知らせは、この質問への答えと一緒にだけ渡す（答える前に取り消した・止めたときに、古い知らせを残さない）
    return { run: setStaff(run, who.id, { task: raw ? clip(raw, 28) : null }), handled: false, note: jobRoutedMessage(aiJobTitle(raw, rawDirect)) };
  }
  run = plain();
  run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.routed", locale, { name: agentName(office, who), title: jobLabel(raw, locale) }) });
  const prevJob = run.jobId;
  run = parkCurrent(run, at, () => uid("job", at), fresh);
  run = moveFreshDeliveries(unpark(run, run.jobs!.find((j) => j.id === id)!, !sameWork), fresh, prevJob, turn.at);
  run = setStaff(run, who.id, { status: "waiting", bubble: null, task: raw ? clip(raw, 28) : null });
  // この番で新しく頼んだ担当に、付け替えた仕事の前の報告が残っていれば、それはここで渡す
  // （前の報告を新しい依頼の報告として数えると、新しい報告が届いても渡されない）
  const earlier = currentReports(run).filter((r) => fresh.has(r.staffId));
  if (earlier.length) run = { ...run, reports: run.reports.filter((r) => !earlier.includes(r)) };
  // 付け替えた仕事の報告がそろっていれば、付け替えの知らせと一緒に渡す（別の仕事の報告は混ぜない）
  const from = effects.length;
  run = collectReports(run, office, at, effects, locale, true);
  const before = earlier.length ? reportsText(office, earlier) : "";
  if (earlier.length) run = { ...run, turnPlan: { ...run.turnPlan, delivered: [...(run.turnPlan?.delivered ?? []), ...earlier] } };
  const routed = [jobRoutedMessage(aiJobTitle(raw, rawDirect), parseLeadDirectives(said).delegations.length > 0), before].filter(Boolean).join("\n\n");
  run = { ...run, turnPlan: { ...run.turnPlan, follows: true } };
  const i = effects.findIndex((e, k) => k >= from && e.t === "send" && e.staffId === who.id);
  if (i >= 0) {
    const e = effects[i] as Extract<OfficeEffect, { t: "send" }>;
    effects[i] = { ...e, text: `${routed}\n\n${e.text}` };
  } else {
    run = setStaff(run, who.id, { status: "working", bubble: officeT("engine.thinking", locale), ...clearTurn() });
    effects.push({ t: "send", staffId: who.id, text: routed });
  }
  run = { ...run, busy: true, usage: openClock(run.usage, at) };
  // 付け替えた仕事の確認は、その仕事（付け替えた版）に結び付けて出す（答えは付け替えた番のあとで渡す）
  run = recordAsks(run, office, who, { approvals: parseLeadDirectives(said).approvals, questions: [] }, "bound", turn, at, locale).run;
  return { run, handled: true };
}

function finishTurn(run0: OfficeRun, office: Office, who: Staff, at: number, effects: OfficeEffect[], locale: Locale, measured:boolean): OfficeRun {
  const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, locale, vars);
  let run = run0;
  const rt = run.staff[who.id];
  const lead = leadOf(office);
  if (!rt || !lead) return run;
  const recorded = recordFinishedTurn(run, office, who, rt, at, locale);
  run = recorded.run;
  const arts = recorded.arts;
  const draft = rt.draft;
  // 計画文に例として現れた依頼や完了の合図も、そのまま資料として表示する。
  if (who.lead && rt.planning) {
    // 計画の番も返事を終えて閉じた：この番で渡した報告・答えは渡し終えた（開き直しで受け取り不明として戻さない＝二重に渡さない）
    const planned = run.leadTurn;
    if (planned) {
      run = { ...run };
      delete run.leadTurn;
      if (planned.answers?.length) run = removeAsks(run, new Set(planned.answers));
    }
    run = pushLog(run, { kind: "lead", agent: agentStamp(office, who), staffId: who.id,
      text: t("plan.result") + "\n\n" + (draft.trim() || t("plan.empty")), at, work: turnWork(rt, at, locale) });
    return setStaff(run, who.id, { status: "idle", bubble: null });
  }
  if (!who.lead) {
    // AI：会話に残してから、報告として預かる
    run = pushTools(run, office, who, rt, at, locale);
    run = pushThread(office, run, who, "out", draft, at);
    // 許可を断ると、そこで番を終える AI がある。できあがった報告として渡さない
    if (rt.denied) run = pushThread(office, run, who, "system", t("engine.deniedEnd"), at);
    // 依頼元のある質問だけを報告待ちの列に載せる。質問自体から実行や承認は発生させない。
    const delegated = run.awaiting.includes(who.id);
    const files = arts.map(a => a.target);
    const withheld = delegated && (!mayRelay(office, draft) || files.some(file => !mayRelay(office, file)));
    const questionTo = delegated && !rt.denied && !withheld && parseLeadDirectives(draft).question ? agentAddress(who) : undefined;
    run = setStaff(run, who.id, rt.denied || questionTo || withheld ? { status: "idle", bubble: null } : { status: "done", bubble: t("engine.done") });
    if (delegated) {
      run = endDelegation(run, who.id, rt.denied ? "denied" : withheld ? "withheld" : questionTo ? "question" : "reported", at);
      const text = withheld ? t("task.private") : rt.denied ? `${draft}\n利用者が許可を断ったので、途中で終えました。`.trim() : draft;
      const job = jobOf(run, who.id)?.id;
      // 許可を断って途中で終えた報告でも、担当が依頼を受け取ったあと（返事の文・道具・出力があった）なら、受け取った印を付ける
      // （添付つきの直接の依頼で、受け取った依頼の結果と控えを取りまとめ役へ届ける。外へ送る前に断った依頼は担当に届いていない）
      const received = !withheld && !!rt.denied && !rt.unsent && (!!draft.trim() || Object.keys(rt.tools).length > 0 || rt.turnOut > 0);
      run = keepReport(run, { staffId: who.id, text, files: withheld ? [] : files,
        failed: withheld || !!rt.denied, ...(questionTo ? { questionTo } : {}), ...(job ? { job } : {}), ...(received ? { received: true as const } : {}) }, at);
      if (withheld) run = pushLog(run, { kind: "system", staffId: who.id, text, at });
      else run = pushNotice(office, run, who.id, t("engine.reported", { name: agentName(office, who), lead: agentName(office, lead) }), at);
      run = collectReports(run, office, at, effects, locale);
    }
    return run;
  }

  // この番が向いていた仕事・版といまが違えば（取り消し・付け替えのあと）、返事の合図は実行しない
  const turn = run.leadTurn;
  if (turn) { run = { ...run }; delete run.leadTurn; }
  // 番が返事を終えて閉じた：この番で渡した答えは渡し終えた（古い番の返事でも、受け取りは済んでいる）
  if (turn?.answers?.length) run = removeAsks(run, new Set(turn.answers));
  let said = draft;
  /** お客さんへの返事の下書きを、相談の受け箱へ出す */
  const leaveDrafts = (now: OfficeRun, replies: string[]): OfficeRun => {
    if (!replies.length) return now;
    effects.push({ t: "attention", staffId: who.id, title: agentName(office, who) + " · " + t("engine.draftReady"), body: clip(replies[0], 80) });
    return pushNotice(office, attachReplies(now, replies, at, () => uid("q", at), turn), who.id, t("engine.inquiryDraft"), at);
  };
  if (turn && !turnMatches(run, turn)) {
    const late = parseLeadDirectives(parseJobChoice(draft).text);
    run = keepLeadText(run, office, who, rt, late.plain, at, locale);
    run = pushLog(run, { kind: "system", staffId: null, text: jobT("jobs.stale", locale, { name: agentName(office, who) }), at });
    // どの仕事の指示かを決める前の番は、取り消した仕事のものとは限らない。書いた下書きは捨てない
    if (turn.choices) run = leaveDrafts(run, late.replies);
    run = setStaff(run, who.id, leadRest(run, locale));
    return collectReports(run, office, at, effects, locale);
  }
  // 番号の無い仕事で報告を読んだ番が、並行受付をオンにしたあとに終わった：このあと仕事に番号を付けるので、
  // この番で渡した報告の依頼の記録にも同じ番号を付けておく（番の記録はここで消えるため）
  if (turn?.delivered?.some((r) => !r.job) && run.parallel && !run.jobId) {
    run = ensureJobId({ ...run, leadTurn: turn, jobAt: run.jobs?.length ? at : run.jobAt }, at, () => uid("job", at));
    run = { ...run };
    delete run.leadTurn;
  }
  // この番で仕事が決まったか（決まっていない「どの仕事か」の番の質問は、答えのあとでもう一度選んでもらう）
  let decided = !turn?.choices;
  let routedNote: string | undefined;
  if (turn?.choices) {
    const picked = parseJobChoice(draft);
    said = picked.text;
    const fresh = freshStaff(run, turn);
    const withCurrent = !!turn.job && turn.choices[0] === turn.job;
    if (picked.choice?.intent === "new") {
      // 新しい仕事。いまの仕事（待ち・報告・確認や質問）は止めて置いて、続けて待つ。
      // 候補の並びは出したときのまま（振り分けの答えを渡すまでに、いまの仕事が候補の別の仕事に替わっていることがある）なので、
      // いまの仕事に番号があれば、候補の先頭でなくても新しい番号にする（別件の確認・質問を、いまの仕事の番号にしない）
      // いまの仕事に番号が無くても新しい仕事にする（前の仕事の題・受け付けた時刻のまま完了を記録しない）
      run = startNewJob(run, who, turn, fresh, at, locale);
      decided = true;
    } else if (picked.choice) {
      const routed = routeChoice(run, office, who, rt, turn, picked.choice, said, fresh, at, effects, locale);
      // 仕事を選べなかった・付け替えた番でも、書いた下書きは捨てない（ほかの合図は、この番では実行しない）
      if (routed.handled) return leaveDrafts(routed.run, parseLeadDirectives(said).replies);
      run = routed.run;
      routedNote = routed.note;
      decided = true;
    } else if (!parseLeadDirectives(said).question) {
      // 合図が無い：新しい仕事にはしない（「止めて」「直して」の合図漏れで別の仕事を作らない）。
      // 候補がいまの仕事1件だけなら、その続きとして扱う（同じ返事の確認もこの仕事のもの）。ほかの仕事も候補にあれば、どれかに黙って当てず利用者に確かめる。
      // 合図の無い質問は、候補が1件でも振り分けの質問のまま（答えの番で、続けるか新しい仕事にするかを選べる）
      if (!withCurrent || turn.choices.length > 1)
        return leaveDrafts(askWhichJob(run, office, who, rt, turn, said, at, effects, locale), parseLeadDirectives(said).replies);
      run = pushLog(run, { kind: "system", staffId: null, at, text: jobT("jobs.noChoice", locale, { name: agentName(office, who), title: jobLabel(run.usage.title, locale) }) });
      decided = true;
    }
  }

  // 依頼を受ける AI：合図を読む
  const goal=run.localGoal?.status==="active" && run.usage.forGoal ? run.localGoal : undefined;
  if (run.localGoal && run.usage.forGoal && !goal && !currentAwaiting(run).length) {
    // 不許可の後に届いた本文は残す。完了・続行・追加の委任は実行しない。
    const work=turnWork(rt,at,locale);
    const text=unfinishedPlain(draft);
    if(text || work) run=pushLog(run,{kind:"lead",agent:agentStamp(office,who),staffId:who.id,
      text:text || t("engine.workRecord"),at,work,workOnly:!text});
    return setStaff(run,who.id,{status:"idle",bubble:null});
  }
  const signal=goal && goalSignal(said);
  const parsed = parseLeadDirectives(signal==="next"?said.trim().slice(0,-"[[目標続行]]".length).trimEnd():said);
  const d = parsed;
  const retryingRecipient = run.checkingRecipient;
  if (retryingRecipient) run = { ...run, checkingRecipient: undefined };
  const work = turnWork(rt, at, locale);
  if (d.plain || work) run = pushLog(run, { kind: "lead", agent: agentStamp(office, who), staffId: who.id, text: d.plain || t("engine.workRecord"), at, work, workOnly: !d.plain });
  if (rt.denied) run = pushLog(run, { kind: "system", staffId: null, text: t("engine.deniedEnd"), at });
  // どの仕事かを確かめる質問と同じ返事の依頼は、その質問の記録（note）で答えの番に知らせる。会話共通の知らせには入れない
  // （入れると、先に届いた別の仕事の報告の番に、その依頼の本文と頼み直しの案内が混ざる）
  // 道具の前に書いて持ち越した依頼も同じ（同じ依頼を道具の前後に書いても、会話共通の知らせに残さない）
  const asking = !!(turn?.choices && parsed.question);
  const held = rt.denied || !asking ? [] : unsentList(run, office, rt, d.delegations, true);
  // 利用者の記録にも残す（質問が閉じた・宛先が決まらない・届いたか分からない、になっても、送っていない事実は消えない）
  if (held.length) run = noteHeldDelegations(run, office, who, rt, d.delegations, at, locale);
  const unsent = rt.denied || asking ? [] : unsentList(run, office, rt, d.delegations);
  if (unsent.length) {
    const names = [...new Set(unsent.map((x) => x.name))].join(locale === "en" ? ", " : "・");
    // 2回目は聞き直さない（同じ書き方を繰り返す AI で往復が続かないように）。画面には毎回残す。
    run = pushLog(run, { kind: "system", staffId: null, at,
      text: t(run.unsentAsked ? "engine.unsentKept" : "engine.unsentAsk", { name: agentName(office, who), names }) });
    run = { ...run, unsentNote: run.unsentAsked ? undefined : unsentDelegationMessage(unsent) };
  }
  // どの仕事への指示かを確かめる質問（振り分けの番）は、報告を待っていても利用者へ出す。
  // そのときは同じ返事の依頼・確認は実行しない（送っていない依頼として取りまとめ役に知らせてある）
  // 別の仕事だけを待っているとき（いまの仕事に待ちが無い）も同じ（対象が決まる前に依頼を送らない）
  // 質問と同じ返事の依頼は送らない。黙って落とさず、その質問の答えを渡す番の頭で取りまとめ役に知らせる
  // （会話共通の知らせに置くと、先に届いた別の仕事の報告の番で使われてしまう。質問の記録に持たせる）
  const unsentNote = held.length > 0 ? jobAskUnsentNote() : undefined;
  if (currentAwaiting(run).length && !asking) {
    // 同じ返事で再度書かれた依頼や完了の合図より、実際に始まった仕事の受け取りを優先する。
    // 担当の報告を待つ間に書かれた確認・質問も、この仕事に結び付けて利用者に出す（ほかの仕事は止めない）。
    // 答えはその仕事の確認・質問がそろってから、報告と一緒に渡す（collectReports）
    run = recordAsks(run, office, who, d, "bound", turn, at, locale, routedNote).run;
    // 途中で書いた下書きも捨てない（報告を読んだあとの番で、もう一度書くとは限らない）
    run = leaveDrafts(run, d.replies);
    run = setStaff(run, lead.id, { status: "waiting", bubble: t("boss.waitOthers") });
    return collectReports(run, office, at, effects, locale);
  }
  run = leaveDrafts(run, d.replies);

  // 道具で送り済みの依頼を最後の文に書き直しただけ（新しく送る依頼は無い）
  const onlyAgain = d.delegations.length > 0 && d.delegations.every((g) => {
    const s = findStaffByAddress(office, g.to);
    return !!s && !!rt.begun?.includes(begunKey(s.id, g.text));
  });
  // 目標で使用量が不明のまま子の作業を増やしたり、確認の区切りを超えて依頼したりしない。
  let asksRecorded = false;
  if (!asking && d.delegations.length > 0 && (!goal || (measured && run.usage.leadTurns<goalChecks))) {
    // 同じ返事の確認・質問は、依頼の分岐（送る・送れない・宛先の聞き直し）で返事を終えるときも、この仕事の確認・質問として積む
    // （記録から落とさない。依頼を始めて仕事の番号が決まったあとで積む。出すのは presentAsks）
    const keepAsks = () => {
      if (asksRecorded || (!d.approvals.length && !d.questions.length)) return;
      run = recordAsks(run, office, who, d, "bound", turn, at, locale, routedNote).run;
      asksRecorded = true;
    };
    const unknown: string[] = [];
    const targets: { staff: Staff; text: string; job?: string }[] = [];
    const again: Staff[] = [];
    for (const g of d.delegations) {
      const s = findStaffByAddress(office, g.to);
      if (!s) unknown.push(g.to);
      else if (!mayRelay(office, g.text)) {
        run = pushLog(run, { kind: "system", staffId: null, text: t("task.private"), at });
      }
      else if (blockedAssignment(run, s.id)) {
        run = pushLog(run, { kind: "system", staffId: null, text: t("task.blocked", { name: agentName(office, s) }), at });
      }
      else if (heldFor(run, s.id)) run = noteHeld(run, office, s, at, locale);
      // 別の仕事で作業中の担当には送らない（同じ会話の AI に2本の依頼を同時に渡さない）
      else if (busyStaff(run).has(s.id)) {
        const name = agentName(office, s);
        run = pushLog(run, { kind: "system", staffId: null, text: jobT("jobs.busy", locale, { name }), at });
        run = { ...run, busyNote: [run.busyNote, jobBusyNote(name, mayRelay(office, g.text) ? clip(g.text, 200) : "（共有できない内容のため省略）")].filter(Boolean).join("\n") };
      }
      // この返事のうちに道具（delegate_task）で始めた依頼は、最後の文に書き直されていても二度送らない
      else if (rt.begun?.includes(begunKey(s.id, g.text))) { if (!again.includes(s)) again.push(s); }
      else {
        const dup = targets.find((x) => x.staff.id === s.id);
        if (dup) { dup.text += `\n\n${g.text}`; if (g.job) dup.job = g.job; }
        else targets.push({ staff: s, text: g.text, ...(g.job ? { job: g.job } : {}) });
      }
    }
    if (again.length > 0) {
      // 黙って捨てない：同じ依頼をもう一度頼みたかった場合に、利用者が気づけるようにする
      run = pushLogBeforeReply(run, who, { kind: "system", staffId: null, text: t("engine.alreadyBegun", { names: again.map((s) => agentName(office, s)).join(locale === "en" ? ", " : "・") }), at });
    }
    if (targets.length > 0) {
      for (const x of targets) run = startDelegation(office, run, lead, x.staff, x.text, at, effects, locale, undefined, {}, { name: x.job });
      // 止めて置いた仕事の待ちと報告は残す
      const parked = parkedStaff(run);
      // 受け取り不明で戻した前の報告は残す（取りまとめ役へもう一度見せるまで消さない）
      run = { ...run, awaiting: [...run.awaiting.filter((id) => parked.has(id)), ...targets.map((x) => x.staff.id)], reports: run.reports.filter((r) => r.job || r.uncertain) };
      for (const x of targets) run = noteHelper(run, x.staff.id, turn?.id);
      if (unknown.length > 0) run = keepReport(run, { staffId: NOTE, text: unknownStaffMessage(office), files: [], failed: true }, at, turn?.id);
      const names = targets.map((x) => agentName(office, x.staff)).join(locale === "en" ? ", " : "・");
      run = setStaff(run, lead.id, { status: "waiting", bubble: t("engine.handedOff", { names }) });
      keepAsks();
      return run;
    }
    // 道具で送り済みの依頼を書き直しただけなら、同じ返事の確認・質問・完了の扱いへ進む
    if (!onlyAgain) {
    keepAsks();
    if (!unknown.length) return askAboutUnsent(run, lead, effects, locale) ?? setStaff(run, lead.id, { status: "idle", bubble: null, task: null });
    // 宛先を一度訂正しても全員不明なら、同じ問い合わせを延々と繰り返さない。
    if (retryingRecipient) {
      run = recordAsks(run, office, who, { approvals: [], questions: [t("engine.unknownRecipient")] }, "bound", turn, at, locale).run;
      return setStaff(run, who.id, { status: "waiting", bubble: t("engine.answer") });
    }
    run = { ...run, checkingRecipient: true, turnPlan: { ...run.turnPlan, follows: true } };
    run = setStaff(run, lead.id, { status: "working", bubble: t("engine.checkingStaff"), ...clearTurn() });
    effects.push({ t: "send", staffId: lead.id, text: unknownStaffMessage(office) });
    return run;
    }
  }

  if (d.approvals.length || d.questions.length) {
    // 確認・質問は正本に積み、1件ずつ利用者に出す（presentAsks。完全自動の答えと回数の上限もそこで扱う）。
    // どの仕事か決まらない番の質問は、出したときの候補で振り分けの番へ答えを渡す。確認は受け付けない（宛先の決まらない記録）
    const note = [routedNote, unsentNote].filter(Boolean).join("\n") || undefined;
    const rec = recordAsks(run, office, who, d, decided ? "bound" : "triage", turn, at, locale, note);
    run = rec.run;
    if (rec.open) return setStaff(run, who.id, { status: "waiting", bubble: t("engine.answer") });
  }

  if (goal) {
    const last=run.log.at(-1);
    const checked=last?.kind==="lead" && last.staffId===who.id && last.at===at && !!d.plain;
    const matches=(!d.delegations.length || onlyAgain) && goalTeam(office) && goal.target===requestTarget(office) && !rt.denied && !d.replies.length &&
      !run.pending?.length && !run.waitingFiles && !run.permissions.length && !run.approval &&
      !waitingForBoss(run) && !run.limitWait && !run.awaiting.length;
    const complete=!!(matches && checked && signal==="done" && d.done);
    const more=matches && checked && signal==="next" && !d.done && run.usage.leadTurns<goalChecks &&
      measured && !reachedBudget(run.usage);
    run={...run,localGoal:{...goal,checks:goal.checks+1,lastCheck:checked ? last.id : goal.lastCheck}};
    if (more) {
      run=setStaff(run,who.id,{...clearTurn(),status:"working",bubble:t("goal.continuing")});
      effects.push({t:"send",staffId:who.id,text:goalPrompt(goal)});
      return run;
    }
    run=goalProgress(run,complete?"complete":"blocked",at);
    run=setStaff(run,who.id,{status:complete?"done":"idle",bubble:complete?t("goal.complete"):null});
    const message=t(complete?"goal.complete":"goal.blocked");
    run=pushNotice(office,run,who.id,message,at);
    effects.push({t:"attention",staffId:who.id,title:message,body:clip(d.plain,80)});
    if (complete) {
      const files=run.deliveries.filter(x=>run.usage.startedAt!==null && x.at>=run.usage.startedAt).map(x=>x.artifact);
      if(files.length) effects.push({t:"preview",artifacts:files});
    }
    return run;
  }
  // まだ渡していない報告（受け取り不明で戻した報告の再提示など）が残ったまま完了の合図が来たら、先に報告を渡して判断し直してもらう
  // （完了の確認・RUNner への記録が、報告を見せる前に出ないように）。渡せないときは今までどおり進める
  if (d.done && keepsJobs(run) && currentReports(run).some((r) => r.staffId !== NOTE)) {
    const from = effects.length;
    const next = collectReports(setStaff(run, who.id, { status: "waiting", bubble: t("boss.waitOthers") }), office, at, effects, locale);
    if (effects.slice(from).some((e) => e.t === "send" && e.staffId === who.id)) return next;
  }
  // 預かった報告（受け取ったか分からない報告）を渡せないまま完了の合図が来たら、完了にしない
  // （RUNner に記録せず、次の仕事に前の報告を混ぜない。利用者が次に話しかけたとき、報告を見せ直して判断し直してもらう）
  if (d.done && run.holdDelivery && currentReports(run).some((r) => r.staffId !== NOTE)) {
    return setStaff(run, who.id, { status: "idle", bubble: null });
  }
  // 送っていない依頼があれば、完了にせず先に取りまとめ役に確かめてもらう
  const asked = askAboutUnsent(run, who, effects, locale);
  if (asked) return asked;
  // 完了、または合図なしの返事（＝利用者の番）
  // ほかに開いている仕事があれば、この仕事が終わっても会話全体は終わりにしない（報告を待つ）
  // 預かった仕事（held）だけが残っているときは待ちにしない（利用者が話しかけるまで渡さない。自動で待つものは無い）
  run = setStaff(run, who.id, run.jobs?.some((j) => isActive(j) && !j.held) ? { status: "waiting", bubble: t("boss.waitOthers") }
    : { status: d.done ? "done" : "idle", bubble: d.done ? t("engine.jobDone") : null });
  if (d.done) {
    // 番号の無い仕事の完了：その仕事への「届いたか分からない」答えを、次の仕事へ送り直さない
    if (!numbered(run)) run = endLooseAsks(run);
    run = pushNotice(office, run, who.id, t("engine.jobFinished"), at);
    effects.push({ t: "attention", staffId: who.id, title: agentName(office, who) + " · " + t("engine.finished"), body: clip(d.plain || run.staff[who.id]?.task || "", 80) });
    const all = finishedFiles(run);
    if (all.length > 0) effects.push({ t: "preview", artifacts: all });
    // RUNner につながっている PC なら、この仕事を RUNner に「済んだタスク」として書き込む（題＝この仕事の最初の指示）
    const startedAt = run.usage.startedAt;
    if (startedAt !== null && !run.usage.forGoal) {
      const first = run.log.find((m) => m.kind === "boss" && m.at >= startedAt);
      const said = (run.usage.title ?? first?.text ?? run.staff[who.id]?.task ?? "").replace(/\s+/g, " ").trim();
      // 題は PC の外（RUNner）へ出る。最初の指示に鍵らしい文字が貼られていたら、題には出さない（会話の発言は変えない）。
      // 題は200字で切ってあるので、切る前の指示の全体でも確かめる（切れ目にかかった鍵の頭を出さない）
      const risky = !tellable(said) || (run.usage.title ? titleRisky(run) : first !== undefined && secretTitle(first.text));
      const title = said && risky ? t("work.privateTool") : said;
      // 別の仕事として受けた仕事は、受け付けた時刻で分ける（同じ会話の別の仕事を同じ記録にしない）
      if (title) effects.push({ t: "runner_done", title, summary: d.plain ?? "", jobKey: run.jobAt ?? startedAt });
    }
  } else if (d.plain) {
    effects.push({ t: "attention", staffId: who.id, title: t("engine.reply", { name: agentName(office, who) }), body: clip(d.plain, 80) });
  }
  return run;
}

/** 案件ボードの4列。 */
export type BoardColumn = "idle" | "working" | "waiting" | "done";

export function boardOf(run: OfficeRun, office: Office): Record<BoardColumn, { staff: Staff; note: string | null }[]> {
  const cols: Record<BoardColumn, { staff: Staff; note: string | null }[]> = { idle: [], working: [], waiting: [], done: [] };
  for (const s of office.staff) {
    const rt = run.staff[s.id];
    const status = rt?.status ?? "idle";
    // 依頼を受ける AIがAIの報告を待っている間は「作業中」に置く（利用者の番ではない）
    const needsBoss = status === "waiting" && (run.approval?.staffId === s.id || run.permissions.some((p) => p.staffId === s.id) || run.log.some((m) => m.kind === "question" && !m.answered && m.staffId === s.id));
    const col: BoardColumn = status === "waiting" ? (needsBoss ? "waiting" : "working") : status;
    cols[col].push({ staff: s, note: col === "idle" ? null : rt?.bubble ?? rt?.task ?? null });
  }
  return cols;
}

/** 利用者の確認・返事・許可を待っている件数。 */
export function waitingForBoss(run: OfficeRun): number {
  return (run.approval ? 1 : 0) + run.permissions.length + run.log.filter((m) => m.kind === "question" && !m.answered).length;
}
