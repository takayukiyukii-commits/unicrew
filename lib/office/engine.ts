import { explanation, failureDetail, workDetails, type WorkDetails } from "./work-details";
import { canAnswerProvider, providerQuestions } from "./provider-question";
import { lastContext, switchProvider } from "./provider-memory";
import { currentTasks, hasProviderWork, needsProviderResult } from "./provider-tasks";
import { agentFailure, failureKind, restartsAfterRefusal, type FailureKind } from "./agent-failure";
import { noticeUntil } from "./limit-wait";
import { unaskedText } from "./unasked";
import { beginDelegation, blockedAssignment, canResumeTask, canStopTask, endDelegation, interruptDelegations, isTaskRole, lastDelegation, mayRelay, taskDirection, taskFor, taskNeedsApproval, type TaskLimits } from "./delegated-task";
import { agentAddress, agentName, agentSessionKey, agentStamp, knownAgent, rosterKey, sameSession } from "./agents";
/**
 * AIオフィスの進行役。出来事（利用者の指示・AI の実況）を受けて、会社の「いま」を次に進める。
 *
 * 画面にも Tauri にも触らない。`step(run, office, input, locale)` が新しい状態と
 * 「外でやってほしいこと（effects）」を返すだけなので、録った実況を流して試験できる。
 */
import { commandInput } from "./composer-command";
import { canReviewArguments, containsManual, manualChanged, markPrivateQuotes, shareable } from "./shareable";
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
import type { Locale } from "../i18n";
import { officeT, type OfficeKey } from "./i18n";
import { describeOfficeTool } from "./tool-text";
import { asksToLeave, leaveText, markText } from "../agent-marks";
import { askDetail } from "./ask-text";
import { collectArtifacts } from "../turn-artifacts";
import { cleanJobName } from "./job-name";
import type { ToolUseBlock } from "../types";
import {
  delegationMessage,
  findStaffByAddress,
  inquiryMessage,
  parseLeadDirectives,
  delegationStateNote,
  unsentDelegationMessage,
  reportsMessage,
  unfinishedPlain,
  unknownStaffMessage,
} from "./protocol";
import type {
  AutoLevel,
  AutoReply,
  Office,
  OfficeEffect,
  OfficeInput,
  OfficeRun,
  Staff,
  StaffRuntime,
  ThreadLine,
  TurnWork,
} from "./types";

export const MAX_LOG = 200;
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

let seq = 0;
function uid(prefix: string, at: number): string {
  seq = (seq + 1) % 1_000_000;
  return `${prefix}-${at.toString(36)}-${seq.toString(36)}`;
}

// 同じターンで許可待ちから戻る時だけ、開始時刻と使用量を引き継ぐ。
function clearTurn() {
  return { draft: "", carried: undefined, begun: undefined, planning: undefined, compaction: undefined, steerTurn: undefined, tools: {}, turnAt: null, activityAt: undefined, turnIn: 0, turnOut: 0, latestInput: undefined, latestCacheMinutes: undefined, turnSource: undefined, denied: undefined };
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
  return { ...run, staff, log: log.slice(-MAX_LOG), approval: null, reviewRoster: undefined };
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
  if (opts.previous && manualChanged(opts.previous,office)) run = markPrivateQuotes(opts.previous,run);
  if (opts.afterRestart) run = interruptDelegations(run, Date.now());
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
    reports: opts.afterRestart ? [] : run.reports,
    permissions: opts.afterRestart ? [] : run.permissions.filter((p) => ids.has(p.staffId)),
    // 名簿から消えた人の会話は持ち続けない（消した人の分だけ保存が膨らみ続けるため）
    threads: Object.fromEntries(Object.entries(run.threads ?? {}).filter(([id]) => ids.has(id))),
  };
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
  return next;
}

/** そのAIが、利用者の確認か返事を待っているか。 */
function waitsForBoss(run: OfficeRun, staffId: string): boolean {
  return run.approval?.staffId === staffId || run.log.some((m) => m.kind === "question" && !m.answered && m.staffId === staffId);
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
  return { ...run, log: [...run.log, { ...m, id: uid("m", m.at) }].slice(-MAX_LOG) };
}

/** この返事の行の前に入れる（「直前の返事」を使う機能・目標の完了の判定が、返事を指したままになる） */
function pushLogBeforeReply(run: OfficeRun, who: Staff, m: Omit<OfficeRun["log"][number], "id">): OfficeRun {
  const i = run.log.findLastIndex((x) => x.kind === "lead" && x.staffId === who.id && x.at === m.at);
  if (i < 0) return pushLog(run, m);
  return { ...run, log: [...run.log.slice(0, i), { ...m, id: uid("m", m.at) }, ...run.log.slice(i)].slice(-MAX_LOG) };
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
  return run.staff[leadId]?.status !== "working" && run.awaiting.length === 0 && !run.approval && !run.permissions.some((p) => p.staffId === leadId);
}

/** AIへの直接の依頼も、報告は依頼を受ける AIに返す。別の仕事や確認を上書きしない。 */
export function canDirect(run: OfficeRun, office: Office, staffId: string): boolean {
  const lead = leadOf(office);
  return !needsFileCheck(run) && !!office.workspace && !!lead && knownAgent(lead.provider) && staffId !== lead.id && office.staff.some((s) => s.id === staffId && knownAgent(s.provider))
    && run.officeId === office.id && !run.busy && !run.awaiting.length && !run.pending?.length
    && !waitingForBoss(run) && Object.values(run.staff).every((rt) => rt.status !== "working" && rt.status !== "waiting");
}

/** いま指示を受け取れるか（すぐ渡せる、または預かれる）。受け取れないときは、送り手の側で持っていてもらう。 */
export function canTakeInstruction(run: OfficeRun, office: Office): boolean {
  if (run.deviceMove) return false;
  const lead = leadOf(office);
  if (!lead || !knownAgent(lead.provider) || needsFileCheck(run) || run.staff[lead.id]?.planning || run.staff[lead.id]?.compaction) return false;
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
export function beginFreshJob(run: OfficeRun): OfficeRun {
  const staff: Record<string, StaffRuntime> = {};
  for (const [id, s] of Object.entries(run.staff)) {
    staff[id] = { ...s, context: undefined, latestInput: undefined, status: "idle", bubble: null, task: null, turns: 0, inputTokens: 0, outputTokens: 0, unsplitTokens: undefined };
  }
  return { ...run, staff, checkingRecipient: undefined, autoAnswers: 0, autoApprovals: 0, usage: { leadTurns: 0, staffTurns: 0, inputTokens: 0, outputTokens: 0, startedAt: null, activeMs: 0, activeSince: null } };
}

export const BOSS_PREFIX = "【利用者から】\n";
const USER_MARK = "【利用者から】";

/** 仕事の題に残す長さ（RUNner の題の上限と同じ） */
const TITLE_MAX = 200;

/** 仕事の題は最初の指示。途中の相談や返事では変えない（新しい仕事を数え直すと消える）。 */
function titleJob(run: OfficeRun, text: string): OfficeRun {
  const said = text.replace(/\s+/g, " ").trim();
  const title = said.slice(0, TITLE_MAX);
  if (run.usage.title || !title) return run;
  // 切る前の全体で確かめた結果を残す（預かった指示は、終わるときに会話の記録から拾えないため）
  return { ...run, usage: { ...run.usage, title, titlePrivate: !shareable(said) } };
}

/** 題を RUNner に出さないか。この版で決めた題は、決めたときの結果だけを使う（あとから来た発言で判定し直さない）。
 *  0.10.2 までの保存は結果を持たない。題は「空白を詰めた指示の先頭 TITLE_MAX 字」（前の版も同じ式）なので、
 *  それより短い題は指示の全体そのもの（題そのものを確かめれば足りる）。上限の長さの題だけ、題で始まる指示を
 *  全部見て、1つでも鍵らしい文字があるか、1つも見つからなければ出さない。 */
function titleRisky(run: OfficeRun): boolean {
  if (run.usage.titlePrivate !== undefined) return run.usage.titlePrivate;
  const title = run.usage.title ?? "";
  if (title.length < TITLE_MAX) return false;
  const plain = (text: string) => (text.startsWith(BOSS_PREFIX) ? text.slice(BOSS_PREFIX.length) : text).replace(/\s+/g, " ").trim();
  const sources = run.log.filter((m) => m.kind === "boss" && plain(m.text).startsWith(title));
  return sources.length === 0 || sources.some((m) => !shareable(plain(m.text)));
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
  run = { ...run, pending: [], pendingTarget: undefined, pausedRequests: pausedRequests.length ? pausedRequests : undefined };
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
    input.text.trim() && !run0.busy && !run0.pending?.length && !run0.awaiting.length && !waitingForBoss(run0);
  const afterStop = run0.usage.budgetStopped && (
    ((input.t === "boss" || input.t === "inquiry") && input.text.trim()) ||
    (input.t === "direct" && input.text.trim() && canDirect(run0, office, input.staffId)));
  const other=run0.usage.forGoal && run0.localGoal?.status!=="active" && !run0.busy && !run0.awaiting.length &&
    !waitingForBoss(run0) && (input.t==="inquiry" || input.t==="boss" || input.t==="direct") && input.text.trim();
  if (scheduled || afterStop || other) run0 = beginFreshJob(run0);
  if (run0.reviewRoster && run0.reviewRoster !== rosterKey(office) && input.t !== "suspend") {
    return { run: separateReviews(run0, locale), effects: [] };
  }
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
  if (input.t === "suspend" || (input.t === "stop" && !input.budget) || input.t === "task_stop" ||
      input.t === "start_failed" || (input.t === "agent" && (input.ev.kind === "error" || input.ev.kind === "result"))) {
    for (const s of office.staff) {
      if (input.t === "agent" && input.ev.kind === "result" && input.staffId === s.id) continue;
      const previous = run0.staff[s.id], next = r.run.staff[s.id];
      if (previous && !next?.turnIn && !next?.turnOut)
        r.run = interruptedUsage(r.run, s, previous, input.at, keep);
    }
  }
  const pendingReview = r.run.approval || r.run.log.some((m) => m.kind === "question" && !m.answered);
  const reviewRoster = pendingReview ? run0.reviewRoster ?? rosterKey(office) : undefined;
  if (r.run.reviewRoster !== reviewRoster) r.run = { ...r.run, reviewRoster };
  if (r.budgetStop && input.t === "agent") return stopAtBudget(r.run, office, input, locale, keep);
  if (r.run.localGoal && r.run.usage.forGoal && "at" in input) {
    const paused=input.t==="stop" || input.t==="suspend";
    const denied=(input.t==="permission" && !input.allow && r.run!==run0) ||
      (input.t==="provider_answer" && !input.picks && r.run!==run0) || (input.t==="approve" && !input.ok && r.run!==run0);
    const failed=interruptsJob(input,run0) || denied || (input.t==="task_stop" && r.run!==run0);
    const limit=input.t==="agent" && input.ev.kind==="result" && failureKind(input.ev.subtype)==="limit";
    r.run=goalProgress(r.run,paused?"paused":failed?(limit?"usage_limited":"blocked"):"active",input.at);
  }
  const lead = leadOf(office);
  if (lead && (run0.routineResults?.length || (input.t === "boss" && input.routine))) {
    const failed = (input.t === "start_failed" || input.t === "agent") &&
      input.staffId === lead.id && interruptsJob(input, run0);
    r.run = recordRoutineStep(run0, r.run, input, lead.id, failed, office.worktree?.branch ?? office.localBranch?.current);
  }
  // 添付を確認した一通に、前後で預かった別の指示を混ぜない。
  const barrier = r.run.waitingFiles?.state === "queued" ? r.run.waitingFiles : undefined;
  const allPending = r.run.pending ?? [];
  const pending = barrier ? allPending.slice(0,barrier.before) : allPending;
  // 預かっていた指示：依頼を受ける AIの返事が普通に終わって手が空いたら、まとめて渡す。
  // 失敗で止まった直後には渡さない（同じ返事の「失敗」の知らせが続けて届き、次の仕事まで止めてしまうため。次に指示を送ったとき一緒に渡す）
  // （AIの返事では渡さない。依頼を受ける AIが失敗で止まったあとに、まだ動いていたAIの返事が届くことがある）
  const turnEnded = (input.t === "agent" && input.ev.kind === "result" && input.staffId === lead?.id && !failedResult(run0, lead.id, input.ev.subtype)) || input.t === "sync";
  const leadRt = lead ? r.run.staff[lead.id] : undefined;
  if (lead && leadRt && turnEnded && pending.length > 0 && leadFree(r.run, lead.id) && !waitsForBoss(r.run, lead.id) && (leadRt.status === "done" || leadRt.status === "idle")) {
    const at = "at" in input ? input.at : Date.now();
    const after = allPending.slice(pending.length);
    let run: OfficeRun = { ...r.run, pending: after, pendingTarget: after.length ? r.run.pendingTarget : undefined,
      ...(barrier && {waitingFiles:{...barrier,before:0}}) };
    if (leadRt.status === "done") {
      // 「完了」のあとの指示は、新しい仕事として数え直す
      run = beginFreshJob(run);
      const first = pending[0];
      const asked = first.startsWith(BOSS_PREFIX) ? first.slice(BOSS_PREFIX.length) : first;
      run = setStaff(run, lead.id, { task: clip(asked, 28) });
      if (asked !== first) run = titleJob(run, asked);
    }
    run = setStaff(run, lead.id, { status: "working", bubble: officeT("engine.thinking", locale), ...clearTurn() });
    run = { ...run, busy: true, usage: openClock(run.usage, at) };
    r.run = run;
    r.effects = [...r.effects, { t: "send", staffId: lead.id, text: pending.join("\n\n") }];
  }
  if (lead) {
    const told = withLeadFacts(r.run, r.effects, office, lead, input.t === "boss" && !!input.routine);
    r.run = told.run;
    r.effects = told.effects;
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
  return r;
}

function stepInner(run0: OfficeRun, office: Office, input: OfficeInput, locale: Locale, tokenBudget?:number, keep?: Retention): StepResult {
  const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, locale, vars);
  const effects: OfficeEffect[] = [];
  const lead = leadOf(office);
  let run = run0;
  if (!lead) return { run, effects };

  /** 依頼を受ける AIに渡す。手が空いていなければ預かっておき、空いたときに渡す（返事の途中に割り込まない）。 */
  const sendOrHold = (text: string, at: number, answersQuestion = false) => {
    const held = run.pending ?? [];
    if (leadFree(run, lead.id)) {
      // 預かったままの指示があれば一緒に渡す（質問への返事は先に、ほかは届いた順に）
      run = { ...run, pending: [], pendingTarget: undefined };
      return sendToLead((answersQuestion ? [text, ...held] : [...held, text]).join("\n\n"), at);
    }
    if (held.length + (run.pausedRequests?.length ?? 0) >= MAX_PENDING) {
      run = pushLog(run, { kind: "system", staffId: null, text: t("engine.queueFull", { n: MAX_PENDING }), at });
      return;
    }
    run = { ...run, pending: [...held, text], pendingTarget: held.length && run.pendingTarget ? run.pendingTarget : requestTarget(office) };
    run = pushLog(run, { kind: "system", staffId: null, text: t("engine.queued", { name: agentName(office, lead) }), at });
  };
  const sendToLead = (text: string, at: number, auto?: AutoReply) => {
    run = setStaff(run, lead.id, { status: "working", bubble: t("engine.thinking"), ...clearTurn() });
    run = { ...run, busy: true, usage: openClock(run.usage, at) };
    effects.push(auto ? { t: "send", staffId: lead.id, text, auto } : { t: "send", staffId: lead.id, text });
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
      run=beginFreshJob(run);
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
    case "delegate":
    case "task_resume": {
      const fromTool = input.t === "delegate" || input.by === "lead";
      const leader = run.staff[lead.id];
      if (run.officeId !== office.id || needsFileCheck(run) || !office.workspace || !leader ||
          (fromTool && (!leader.started || leader.status !== "working")) ||
          run.usage.budgetStopped || run.approval || run.limitWait || run.permissions.length) return { run, effects };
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
        run = { ...run, reports: run.reports.filter(r => r.staffId !== member.id) };
      }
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
      if (!task || !canStopTask(run, task.member, task.row) ||
          (input.by === "lead" && (!run.staff[lead.id]?.started || run.staff[lead.id].status !== "working"))) return { run, effects };
      const member = task.member;
      const rt = run.staff[member.id];
      const note = t("task.stopped", { name: agentName(office, member) });
      run = keepUnfinished(run, office, member, rt, input.at, locale, true);
      run = endDelegation(run, member.id, "stopped", input.at, input.by);
      run = pushThread(office, run, member, "system", note, input.at);
      run = pushLog(run, { kind: "system", staffId: null, text: note, at: input.at });
      run = setStaff(run, member.id, { status: "idle", started: false, bubble: null, ...clearTurn() });
      run = { ...run, permissions: run.permissions.filter(p => p.staffId !== member.id),
        reports: [...run.reports, { staffId: member.id, text: "この依頼は停止されました。成果として扱わず、利用者の新しい依頼なしに再送・代行しないでください。", failed: true, files: [] }] };
      effects.push({ t: "stop", staffId: member.id });
      return { run: settle(collectReports(run, office, input.at, effects, locale), input.at), effects };
    }
    case "organize":
      if (input.staffId !== lead.id && mayOrganize(run, input.staffId)) {
        run = setStaff(run, input.staffId, { placement: placement(input.choice, input.at, input.reminders) });
      }
      return { run, effects };
    case "idle_stopped":
      // 停止処理中に次の依頼が来ていても、その内容や会話番号には触れない。
      if (run.staff[input.staffId]) run = setStaff(run, input.staffId, { started: false });
      return { run, effects };

    case "direct": {
      const text = input.text.trim();
      const member = office.staff.find((s) => s.id === input.staffId);
      if (!text || !member || !knownAgent(member.provider) || !knownAgent(lead.provider) || !canDirect(run, office, member.id)) return { run, effects };
      if (run.staff[lead.id]?.status === "done") run = beginFreshJob(run);
      run = titleJob(run, text);
      run = pushThread(office, run, member, "direct", text, input.at);
      run = pushLog(run, { kind: "boss", staffId: null, text: t("crew.directTo", { name: agentName(office, member), text }), at: input.at });
      // 本人からの直接の依頼には仕事名が無い。前の仕事名を残さない（別の仕事に見せない）
      run = setStaff(run, member.id, { status: "working", task: clip(text, 28), bubble: t("engine.thinking"), job: undefined, ...clearTurn() });
      run = setStaff(run, lead.id, { status: "waiting", task: clip(text, 28), bubble: t("engine.handedOff", { names: agentName(office, member) }) });
      run = { ...run, briefed: true, awaiting: [member.id], reports: [
        { staffId: NOTE, text: `【利用者から${agentName(office, member)}への直接の依頼】\n${text}`, files: [], failed: false,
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
      // 直接の依頼が起動前の確認で止まったときは、その原文を失敗報告に載せて別の AI に送らない。
      if (input.toolSettingsBlocked && who && !who.lead && run.awaiting.length === 1 &&
          run.awaiting[0] === who.id && run.reports.some((item) => item.staffId === NOTE && !item.failed)) {
        run = { ...run, awaiting: [], reports: [] };
        run = setStaff(run, lead.id, { status: "idle", task: null, bubble: null });
        run = pushNotice(office, run, who.id, input.message, input.at);
        run = failStaff(run, office, who.id, input.message, input.at, effects, locale);
        run = pushLog(run, { kind: "system", staffId: null, text: input.message, at: input.at });
        return { run: settle(run, input.at), effects };
      }
      if (input.attached) {
        const message = t("attach.failed");
        run = pushNotice(office, run, input.staffId, message, input.at);
        run = failStaff(run, office, input.staffId, message, input.at, effects, locale);
        return { run: settle(run, input.at), effects };
      }
      run = pushNotice(office, run, input.staffId, t("engine.startFailed", { name: agentName(office, who) }), input.at);
      // 入っていない AI を選んでいるときは、直し方が分かる文にする（生のエラー文だけを出さない）
      const missing = !/session|WSL/i.test(input.message) && /program not found|command not found|no such file|cannot find the (file|path)|見つかりません|os error 2\b/i.test(input.message);
      run = failStaff(run, office, input.staffId, `AI を起動できませんでした（${clip(input.message, 200)}）`, input.at, effects, locale, agentFailure(input.message, locale) ?? t(missing ? "engine.cliMissing" : "engine.startError", { message: clip(input.message, 200), name: agentName(office, who) }), input.failure ?? (missing ? "missing" : failureKind(input.message)));
      return { run: settle(run, input.at), effects };
    }

    case "steer":
      return { run: pushLog(run, { kind: "boss", staffId: null, text: input.text, at: input.at, steering: "sending" }), effects };
    case "steer_result":
      return { run: { ...run, log: run.log.map((m) => m.id === input.id && m.steering === "sending"
        ? { ...m, steering: input.sent ? "sent" : "unknown" } : m) }, effects };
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
    case "auto_revoked": {
      // 完全自動の返事を送る直前に、自動が切られていた：送っていないので、利用者の判断待ちへ戻す
      const who = office.staff.find((s) => s.id === input.staffId);
      if (!who || !run.staff[who.id]) return { run, effects };
      const name = agentName(office, who);
      if (input.auto.kind === "approval") {
        const ap = input.auto.approval;
        // もう別の確認を待っているときは、上書きしない（記録にだけ残す）
        if (run.approval) {
          run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoRevokedApprovalBusy", { title: ap.title }), at: input.at });
          return { run: settle(run, input.at), effects };
        }
        run = { ...run, approval: { ...ap, staffId: who.id, at: input.at } };
        run = setStaff(run, who.id, { status: "waiting", bubble: t("engine.review"), ...clearTurn() });
        run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoRevokedApproval", { title: ap.title }), at: input.at });
        run = pushNotice(office, run, who.id, name + " · " + t("engine.reviewNotice", { title: ap.title }), input.at);
        effects.push({
          t: "attention", staffId: who.id,
          title: name + " · " + t("engine.reviewReady"),
          body: clip(ap.title, 80),
          ask: { tag: `approval:${ap.id}`, actions: [{ id: "ok", label: t("approval.ok") }, { id: "open", label: t("notify.open") }] },
        });
        return { run: settle(run, input.at), effects };
      }
      const qid = input.auto.questionId;
      const question = run.log.find((m) => m.id === qid);
      if (qid) run = { ...run, log: run.log.map((m) => (m.id === qid ? { ...m, answered: false } : m)) };
      run = setStaff(run, who.id, { status: "waiting", bubble: t("engine.answer"), ...clearTurn() });
      run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoRevokedAnswer", { name }), at: input.at });
      run = pushNotice(office, run, who.id, t("engine.question", { name }), input.at);
      effects.push({ t: "attention", staffId: who.id, title: t("engine.question", { name }), body: clip(question?.text ?? "", 80) });
      return { run: settle(run, input.at), effects };
    }

    case "boss": {
      const text = input.text.trim();
      if (!text || run.staff[lead.id]?.planning || run.staff[lead.id]?.compaction ||
          (input.planning && (!canPlan(run, office) || input.attached || input.filePoint || input.routine))) return { run, effects };
      if (input.resume) {
        const kept = run.pausedRequests?.filter(item => item !== input.resume);
        run = {...run,pausedRequests:kept?.length ? kept : undefined};
      }
      if (run.checkingRecipient && leadFree(run, lead.id)) run = { ...run, checkingRecipient: undefined };
      // 利用者が話したら、送っていない依頼をまた取りまとめ役に確かめてもらえる
      if (run.unsentAsked) run = { ...run, unsentAsked: undefined };
      // 質問に答えた扱いにする（いちばん新しい未回答の質問）
      const lastQ = [...run.log].reverse().find((m) => m.kind === "question" && !m.answered);
      if (lastQ) run = { ...run, log: run.log.map((m) => (m.id === lastQ.id ? { ...m, answered: true } : m)) };
      // 「完了」と言われたあとの指示だけを新しい仕事として数え直す（途中の相談では数字を消さない）
      const fresh = !input.routine?.id.startsWith("limit.") && !run.busy && run.awaiting.length === 0 &&
        !run.approval && !lastQ && run.staff[lead.id]?.status === "done";
      if (fresh) run = beginFreshJob(run);
      // 完了のあとも残っている担当を待つ間の指示は、次の仕事の題になる（預かりから渡すときに付ける）
      if (run.staff[lead.id]?.status !== "done") run = titleJob(run, text);
      run = pushLog(run, { kind: "boss", staffId: null, text, at: input.at,
        instruction: !input.planning && !input.attached && !input.routine && leadFree(run, lead.id),
        ...(input.attached && !input.routine && leadFree(run, lead.id) ? { manualAttachment: true } : {}),
        ...(!input.routine && input.filePoint && leadFree(run, lead.id) && !run.pending?.length
          ? { filePoint: input.filePoint } : {}) });
      run = setStaff(run, lead.id, { task: fresh ? clip(text, 28) : run.staff[lead.id]?.task ?? clip(text, 28) });
      run = { ...run, briefed: true };
      sendOrHold(`${BOSS_PREFIX}${text}`, input.at, !!lastQ);
      if (input.planning) run = setStaff(run, lead.id, { planning: true, bubble: t("plan.working") });
      return { run, effects };
    }

    case "inquiry": {
      const text = input.text.trim();
      if (!text) return { run, effects };
      run = { ...run, inbox: [{ id: uid("q", input.at), text, at: input.at, reply: null, replyAt: null }, ...run.inbox].slice(0, 30) };
      run = pushNotice(office, run, null, t("engine.inquiry"), input.at);
      if (!run.staff[lead.id]?.task) run = setStaff(run, lead.id, { task: clip(t("engine.inquiryTask", { text }), 28) });
      sendOrHold(inquiryMessage(text), input.at);
      return { run, effects };
    }

    case "approve": {
      const ap = run.approval;
      if (!ap) return { run, effects };
      // 通知のボタンからの答え：もう別の確認に変わっていたら何もしない（古い通知で新しい確認を通さない）
      if (input.approvalId !== undefined && input.approvalId !== ap.id) return { run, effects };
      // 確認への答えも利用者の発言なので、送っていない依頼の聞き直しをもう1回できるようにする
      run = { ...run, approval: null, cheerAt: input.ok ? input.at : run.cheerAt, unsentAsked: undefined };
      const comment = input.comment.trim();
      run = pushLog(run, {
        kind: "boss",
        staffId: null,
        text: t(input.ok ? "engine.approved" : "engine.rejected", { title: ap.title, comment: comment ? t("engine.comment", { comment }) : "" }),
        at: input.at,
      });
      sendToLead(
        input.ok
          ? `【利用者から】「${ap.title}」は OK です。${comment ? `\n${comment}` : ""}\n続きを進めてください。`
          : `【利用者から】「${ap.title}」は差し戻しです。${comment ? `\n直してほしい点: ${comment}` : "\n直してほしい点は書かれていません。どこを直すかを質問してください。"}`,
        input.at,
      );
      return { run, effects };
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
      if (!input.allow) run = setStaff(run, ask.staffId, { denied: true });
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
      const ap = run.approval;
      const openQ = [...run.log].reverse().find((m) => m.kind === "question" && !m.answered);
      if (ap && (run.autoApprovals ?? 0) >= MAX_AUTO_APPROVALS) {
        // 上限に届いた仕事の確認は、切り替え直しでは通さない（利用者が「OKを出す」を押す）
      } else if (ap) {
        run = { ...run, approval: null, cheerAt: input.at, autoApprovals: (run.autoApprovals ?? 0) + 1 };
        run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoApproved", { title: ap.title, detail: approvalDetail(ap.body, ap.file, locale) }), at: input.at });
        sendToLead(AUTO_OK(ap.title), input.at, { kind: "approval", approval: ap });
      } else if (openQ && run.staff[lead.id]?.status === "waiting" && (run.autoAnswers ?? 0) < MAX_AUTO_ANSWERS) {
        run = { ...run, autoAnswers: (run.autoAnswers ?? 0) + 1, log: run.log.map((m) => (m.id === openQ.id ? { ...m, answered: true } : m)) };
        run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoAnswered"), at: input.at });
        sendToLead(AUTO_ANSWER, input.at, { kind: "answer", questionId: openQ.id });
      }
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
      run = { ...run, awaiting: [], reports: [], permissions: [] };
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
      run = { ...run, awaiting: [], reports: [], permissions: [], approval: null, unsentNote: undefined, unsentAsked: undefined };
      // 停止した定期の質問を次の依頼への返事として扱わない。
      if (run.routineResults?.[0]?.state === "waiting") {
        run = { ...run, log: run.log.map((m) => m.kind === "question" && !m.answered ? { ...m, answered: true } : m) };
      }
      run = pausePending(run, office, input.at, locale);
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
          // どの AI で動くかは起動のときに決まる。外へ送るのを断ったあと、Ollama を起動して頼み直せるように、次は起動から始める。
          if (stopped && restartsAfterRefusal(who.provider, ev.subtype)) effects.push({ t: "stop", staffId: who.id });
          // 道具の前に預けた依頼も同じく届けない
          run = setStaff(run, who.id, { before: undefined, ...(stopped ? { draft: unfinishedPlain(rt.draft), carried: undefined } : {}) });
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
    // 主会話が送信中に道具で始めた依頼を、親の失敗後に取り残さない。
    for (const id of run.awaiting) {
      const member = office.staff.find(s => !s.lead && s.id === id);
      const active = run.staff[id];
      if (!member || !active || run.reports.some(r => r.staffId === id)) continue;
      run = keepUnfinished(run, office, member, active, at, locale, true);
      run = endDelegation(run, id, "interrupted", at);
      run = setStaff(run, id, { status: "idle", started: false, bubble: null, ...clearTurn() });
      run = { ...run, permissions: run.permissions.filter(p => p.staffId !== id) };
      effects.push({ t: "stop", staffId: id });
    }
    run = { ...run, awaiting: [], reports: [] };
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
  // 同じ人の失敗を2回数えない
  if (run.awaiting.includes(staffId) && !run.reports.some((r) => r.staffId === staffId)) {
    run = endDelegation(run, staffId, rt?.denied ? "denied" : "failed", at);
    run = { ...run, reports: [...run.reports, { staffId, text: mayRelay(office, message) ? `作業の途中で止まりました。起きたこと: ${message}` : t("task.private"), files: [], failed: true }] };
    run = collectReports(run, office, at, effects, locale);
  }
  return run;
}

/** 待っていた報告が全部そろったら、依頼を受ける AIに渡す。 */
function collectReports(run0: OfficeRun, office: Office, at: number, effects: OfficeEffect[], locale: Locale): OfficeRun {
  const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, locale, vars);
  let run = run0;
  const lead = leadOf(office);
  if (!lead) return run;
  const got = new Set(run.reports.map((r) => r.staffId));
  // 主会話がまだ道具を使っている場合は、返事の終了時まで結果を預かる。
  if (run.staff[lead.id]?.status === "working" || run.permissions.some(p => p.staffId === lead.id)) return run;
  const note = run.reports.filter((r) => r.staffId === NOTE).map((r) => mayRelay(office, r.text) ? r.text : t("task.private")).join("\n\n");
  const remaining = run.awaiting.filter((id) => !got.has(id));
  if (remaining.length > 0) {
    const names = remaining.map((id) => agentName(office, office.staff.find((s) => s.id === id))).join(locale === "en" ? ", " : "・");
    run = setStaff(run, lead.id, { bubble: t("engine.waitingReports", { names }) });
    return run;
  }
  if (run.reports.length === 0) return run;
  // 添付を確認できなかった依頼や、担当を外した後の依頼を、依頼を受ける AIが本文だけで進めないようにする。
  if (run.reports.some((r) => r.staffId === NOTE && r.directAttachment) &&
      !run.reports.some((r) => r.staffId !== NOTE && !r.failed)) {
    run = setStaff(run, lead.id, { status: "idle", task: null, bubble: null });
    run = { ...run, awaiting: [], reports: [] };
    return pushLog(run, { kind: "system", staffId: null, text: t("attach.noReport"), at });
  }
  const text = reportsMessage(
    run.reports.filter((r) => r.staffId !== NOTE).map((r) => ({
      name: agentName(office, office.staff.find((s) => s.id === r.staffId)),
      text: r.text,
      files: r.files,
      failed: r.failed,
      questionTo: r.questionTo,
    })),
    note,
  );
  run = { ...run, awaiting: [], reports: [] };
  run = setStaff(run, lead.id, { status: "working", bubble: t("engine.readingReports"), ...clearTurn() });
  effects.push({ t: "send", staffId: lead.id, text });
  return run;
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
    run = {
      ...run,
      deliveries: [...arts.map((a) => ({ id: uid("d", at), staffId: who.id, agent: agentStamp(office, who), artifact: a, at })).reverse(), ...run.deliveries].slice(0, MAX_DELIVERIES),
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
function withLeadFacts(run: OfficeRun, effects: OfficeEffect[], office: Office, lead: Staff, routine: boolean) {
  if (!effects.some((e) => e.t === "send" && e.staffId === lead.id)) return { run, effects };
  // 本文は変えない（送る前の照合＝添付・共有・再開は利用者の原文で行う）。添える事実は別の欄に置き、送る直前につなぐ。
  const out = effects.map((e) => {
    if (e.t !== "send" || e.staffId !== lead.id) return e;
    let before: string | undefined;
    let after: string | undefined;
    if (run.unsentNote) {
      before = run.unsentNote;
      run = { ...run, unsentNote: undefined, unsentAsked: true };
    }
    // 利用者の発言・確認への答えから始まる文だけ（相談の引用に含まれる印・定期実行・完全自動の代わりの返事では添えない）
    const user = fromUser(e, routine);
    if (user) {
      const rows = office.staff.flatMap((s) => {
        const row = s.lead ? null : lastDelegation(run, s.id);
        return row ? [{ name: agentName(office, s), state: row.delegation.state, at: row.delegation.changedAt }] : [];
      }).sort((a, b) => b.at - a.at).slice(0, 8);
      after = delegationStateNote(rows) || undefined;
    }
    return before || after ? { ...e, ...(before && { before }), ...(after && { after }) } : e;
  });
  return { run, effects: out };
}

/**
 * 送っていない依頼＝控えた依頼のうち、最後の文で同じ宛先・同じ本文に書き直されず、この返事のうちに道具
 * （delegate_task）でも始まっていないもの。ほかの AI の報告を待っている間は最後の文の依頼も実行しないので、それも数える。
 * 時刻では比べない（道具の出来事と依頼の受け付けの届く順は前後する・時計は戻る）。
 * 同じ宛先への別の依頼や書き直しも、送ったかは取りまとめ役にしか分からないので知らせる。
 */
function unsentList(run: OfficeRun, office: Office, rt: StaffRuntime, last: ReturnType<typeof parseLeadDirectives>["delegations"]) {
  const key = (to: string, text: string) => begunKey(findStaffByAddress(office, to)?.id ?? to, text);
  const waiting = run.awaiting.length > 0;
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
  if (run.unsentAsked || run.awaiting.length || run.approval || waitingForBoss(run) || run.pending?.length) return null;
  run = { ...run, unsentNote: undefined, unsentAsked: true };
  run = setStaff(run, lead.id, { status: "working", bubble: officeT("engine.thinking", locale), ...clearTurn() });
  effects.push({ t: "send", staffId: lead.id, text: note });
  return run;
}

/** 1回の返事（ターン）が終わったとき。 */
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
      run = { ...run, reports: [...run.reports, { staffId: who.id, text, files: withheld ? [] : files,
        failed: withheld || !!rt.denied, ...(questionTo ? { questionTo } : {}) }] };
      if (withheld) run = pushLog(run, { kind: "system", staffId: who.id, text, at });
      else run = pushNotice(office, run, who.id, t("engine.reported", { name: agentName(office, who), lead: agentName(office, lead) }), at);
      run = collectReports(run, office, at, effects, locale);
    }
    return run;
  }

  // 依頼を受ける AI：合図を読む
  const goal=run.localGoal?.status==="active" && run.usage.forGoal ? run.localGoal : undefined;
  if (run.localGoal && run.usage.forGoal && !goal && !run.awaiting.length) {
    // 不許可の後に届いた本文は残す。完了・続行・追加の委任は実行しない。
    const work=turnWork(rt,at,locale);
    const text=unfinishedPlain(draft);
    if(text || work) run=pushLog(run,{kind:"lead",agent:agentStamp(office,who),staffId:who.id,
      text:text || t("engine.workRecord"),at,work,workOnly:!text});
    return setStaff(run,who.id,{status:"idle",bubble:null});
  }
  const signal=goal && goalSignal(draft);
  const d = parseLeadDirectives(signal==="next"?draft.trim().slice(0,-"[[目標続行]]".length).trimEnd():draft);
  const retryingRecipient = run.checkingRecipient;
  if (retryingRecipient) run = { ...run, checkingRecipient: undefined };
  const work = turnWork(rt, at, locale);
  if (d.plain || work) run = pushLog(run, { kind: "lead", agent: agentStamp(office, who), staffId: who.id, text: d.plain || t("engine.workRecord"), at, work, workOnly: !d.plain });
  if (rt.denied) run = pushLog(run, { kind: "system", staffId: null, text: t("engine.deniedEnd"), at });
  const unsent = rt.denied ? [] : unsentList(run, office, rt, d.delegations);
  if (unsent.length) {
    const names = [...new Set(unsent.map((x) => x.name))].join(locale === "en" ? ", " : "・");
    // 2回目は聞き直さない（同じ書き方を繰り返す AI で往復が続かないように）。画面には毎回残す。
    run = pushLog(run, { kind: "system", staffId: null, at,
      text: t(run.unsentAsked ? "engine.unsentKept" : "engine.unsentAsk", { name: agentName(office, who), names }) });
    run = { ...run, unsentNote: run.unsentAsked ? undefined : unsentDelegationMessage(unsent) };
  }
  if (run.awaiting.length) {
    // 同じ返事で再度書かれた依頼や完了の合図より、実際に始まった仕事の受け取りを優先する。
    run = setStaff(run, lead.id, { status: "waiting", bubble: t("boss.waitOthers") });
    return collectReports(run, office, at, effects, locale);
  }
  if (d.reply) {
    // いちばん古い「まだ返事が無い相談」に付ける（無ければ新しい1件として残す）
    const open = [...run.inbox].reverse().find((q) => q.reply === null);
    run = {
      ...run,
      inbox: open
        ? run.inbox.map((q) => (q.id === open.id ? { ...q, reply: d.reply, replyAt: at } : q))
        : [{ id: uid("q", at), text: "", at, reply: d.reply, replyAt: at }, ...run.inbox].slice(0, 30),
    };
    run = pushNotice(office, run, who.id, t("engine.inquiryDraft"), at);
    effects.push({ t: "attention", staffId: who.id, title: agentName(office, who) + " · " + t("engine.draftReady"), body: clip(d.reply, 80) });
  }

  // 道具で送り済みの依頼を最後の文に書き直しただけ（新しく送る依頼は無い）
  const onlyAgain = d.delegations.length > 0 && d.delegations.every((g) => {
    const s = findStaffByAddress(office, g.to);
    return !!s && !!rt.begun?.includes(begunKey(s.id, g.text));
  });
  // 目標で使用量が不明のまま子の作業を増やしたり、確認の区切りを超えて依頼したりしない。
  if (d.delegations.length > 0 && (!goal || (measured && run.usage.leadTurns<goalChecks))) {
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
      for (const x of targets) {
        run = startDelegation(office, run, lead, x.staff, x.text, at, effects, locale, undefined, {}, { name: x.job });
      }
      run = { ...run, awaiting: targets.map((x) => x.staff.id), reports: [] };
      if (unknown.length > 0) {
        run = { ...run, reports: [{ staffId: NOTE, text: unknownStaffMessage(office), files: [], failed: true }] };
      }
      const names = targets.map((x) => agentName(office, x.staff)).join(locale === "en" ? ", " : "・");
      run = setStaff(run, lead.id, { status: "waiting", bubble: t("engine.handedOff", { names }) });
      return run;
    }
    // 道具で送り済みの依頼を書き直しただけなら、同じ返事の確認・質問・完了の扱いへ進む
    if (!onlyAgain) {
    if (!unknown.length) return askAboutUnsent(run, lead, effects, locale) ?? setStaff(run, lead.id, { status: "idle", bubble: null, task: null });
    // 宛先を一度訂正しても全員不明なら、同じ問い合わせを延々と繰り返さない。
    if (retryingRecipient) {
      const text = t("engine.unknownRecipient");
      run = pushLog(run, { kind: "question", agent: agentStamp(office, who), staffId: who.id, text, at, answered: false });
      run = setStaff(run, who.id, { status: "waiting", bubble: t("engine.answer") });
      run = pushNotice(office, run, who.id, t("engine.question", { name: agentName(office, who) }), at);
      effects.push({ t: "attention", staffId: who.id, title: agentName(office, who), body: text });
      return run;
    }
    run = { ...run, checkingRecipient: true };
    run = setStaff(run, lead.id, { status: "working", bubble: t("engine.checkingStaff"), ...clearTurn() });
    effects.push({ t: "send", staffId: lead.id, text: unknownStaffMessage(office) });
    return run;
    }
  }

  if (d.approval) {
    if (autoLevelOf(office) === "full" && (run.autoApprovals ?? 0) >= MAX_AUTO_APPROVALS) run = noteAutoLimit(run, "autoApprovals", MAX_AUTO_APPROVALS, at, locale);
    else if (autoLevelOf(office) === "full") {
      // 最後まで自動で進める設定：確認を待たずに OK として続ける（題・書かれていた内容・見せるはずだったファイルを記録に残す）
      run = { ...run, cheerAt: at, autoApprovals: (run.autoApprovals ?? 0) + 1 };
      run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoApproved", { title: d.approval.title, detail: approvalDetail(d.approval.body, d.approval.file, locale) }), at });
      run = setStaff(run, who.id, { status: "working", bubble: t("engine.thinking"), ...clearTurn() });
      effects.push({ t: "send", staffId: who.id, text: AUTO_OK(d.approval.title), auto: { kind: "approval", approval: { id: uid("a", at), staffId: who.id, title: d.approval.title, body: d.approval.body, file: d.approval.file, at } } });
      return run;
    }
    const approvalId = uid("a", at);
    run = { ...run, approval: { id: approvalId, staffId: who.id, title: d.approval.title, body: d.approval.body, file: d.approval.file, at } };
    run = setStaff(run, who.id, { status: "waiting", bubble: t("engine.review") });
    run = pushNotice(office, run, who.id, agentName(office, who) + " · " + t("engine.reviewNotice", { title: d.approval.title }), at);
    effects.push({
      t: "attention", staffId: who.id,
      title: agentName(office, who) + " · " + t("engine.reviewReady"),
      body: clip(d.approval.title, 80),
      ask: { tag: `approval:${approvalId}`, actions: [{ id: "ok", label: t("approval.ok") }, { id: "open", label: t("notify.open") }] },
    });
    return run;
  }

  if (d.question) {
    if (autoLevelOf(office) === "full" && (run.autoAnswers ?? 0) < MAX_AUTO_ANSWERS) {
      // 最後まで自動で進める設定：質問は記録に残し、おすすめの案で進めてもらう
      run = pushLog(run, { kind: "question", agent: agentStamp(office, who), staffId: who.id, text: d.question, at, answered: true });
      const autoQid = run.log[run.log.length - 1]?.id ?? null;
      run = pushLog(run, { kind: "system", staffId: null, text: t("engine.autoAnswered"), at });
      run = { ...run, autoAnswers: (run.autoAnswers ?? 0) + 1 };
      run = setStaff(run, who.id, { status: "working", bubble: t("engine.thinking"), ...clearTurn() });
      effects.push({ t: "send", staffId: who.id, text: AUTO_ANSWER, auto: { kind: "answer", questionId: autoQid } });
      return run;
    }
    if (autoLevelOf(office) === "full") run = noteAutoLimit(run, "autoAnswers", MAX_AUTO_ANSWERS, at, locale);
    run = pushLog(run, { kind: "question", agent: agentStamp(office, who), staffId: who.id, text: d.question, at, answered: false });
    run = setStaff(run, who.id, { status: "waiting", bubble: t("engine.answer") });
    run = pushNotice(office, run, who.id, t("engine.question", { name: agentName(office, who) }), at);
    effects.push({ t: "attention", staffId: who.id, title: t("engine.question", { name: agentName(office, who) }), body: clip(d.question, 80) });
    return run;
  }

  if (goal) {
    const last=run.log.at(-1);
    const checked=last?.kind==="lead" && last.staffId===who.id && last.at===at && !!d.plain;
    const matches=(!d.delegations.length || onlyAgain) && goalTeam(office) && goal.target===requestTarget(office) && !rt.denied && !d.reply &&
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
  // 送っていない依頼があれば、完了にせず先に取りまとめ役に確かめてもらう
  const asked = askAboutUnsent(run, who, effects, locale);
  if (asked) return asked;
  // 完了、または合図なしの返事（＝利用者の番）
  run = setStaff(run, who.id, { status: d.done ? "done" : "idle", bubble: d.done ? t("engine.jobDone") : null });
  if (d.done) {
    run = pushNotice(office, run, who.id, t("engine.jobFinished"), at);
    effects.push({ t: "attention", staffId: who.id, title: agentName(office, who) + " · " + t("engine.finished"), body: clip(d.plain || run.staff[who.id]?.task || "", 80) });
    const all = run.deliveries.filter((x) => run.usage.startedAt !== null && x.at >= run.usage.startedAt).map((x) => x.artifact);
    if (all.length > 0) effects.push({ t: "preview", artifacts: all });
    // RUNner につながっている PC なら、この仕事を RUNner に「済んだタスク」として書き込む（題＝この仕事の最初の指示）
    const startedAt = run.usage.startedAt;
    if (startedAt !== null && !run.usage.forGoal) {
      const first = run.log.find((m) => m.kind === "boss" && m.at >= startedAt);
      const said = (run.usage.title ?? first?.text ?? run.staff[who.id]?.task ?? "").replace(/\s+/g, " ").trim();
      // 題は PC の外（RUNner）へ出る。最初の指示に鍵らしい文字が貼られていたら、題には出さない（会話の発言は変えない）。
      // 題は200字で切ってあるので、切る前の指示の全体でも確かめる（切れ目にかかった鍵の頭を出さない）
      const risky = !shareable(said) || (run.usage.title ? titleRisky(run) : first !== undefined && !shareable(first.text));
      const title = said && risky ? t("work.privateTool") : said;
      if (title) effects.push({ t: "runner_done", title, summary: d.plain ?? "", jobKey: startedAt });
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
