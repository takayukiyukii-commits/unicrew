import { canQuote, canQuoteLine, containsManual } from "./shareable";
import { agentSessionKey } from "./agents";
import { findHiddenChars, stripHiddenChars } from "../hidden-chars";
import type { Locale } from "../i18n";
import { LONG_INPUT, turnLines, validSample } from "./context-sample";
import { emptyRun, MAX_LOG } from "./engine";
import { officeT } from "./i18n";
import { canSeparate } from "./projects";
import type { BossMessage, Office, OfficeRun } from "./types";

// 分けた会話には元のやり取りも入る。引き継ぎの後にこの会話で依頼したかだけを見る。
export function beforeFirstRequest(run: Pick<OfficeRun, "busy" | "log">) {
  if (run.busy) return false;
  for (let i = run.log.length - 1; i >= 0; i--) {
    const entry = run.log[i];
    if (entry.kind === "system" && entry.handoffDraft && !entry.mergedReply) return true;
    if (entry.kind === "boss" || entry.kind === "lead") return false;
  }
  return true;
}

export function canFork(office: Office, run: OfficeRun) {
  return office.id === run.officeId && !!office.workspace && !office.worktree && !run.limitWait &&
    !run.reports.length && canSeparate(run);
}

export function canCopyInstruction(text: unknown): text is string {
  return typeof text === "string" && !!text.trim() && text.length <= 4000 && !findHiddenChars(text).length;
}

// 見えない文字は引用からだけ除く。長い文も、元の会話と表示用の履歴には残す。
function quote(text: string, max: number) {
  const cleaned = stripHiddenChars(text.slice(0, max + 1)).trim();
  const cut = text.length > max;
  const excerpt = cleaned.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
  return "“" + excerpt + (cut ? "…" : "") + "”";
}

function copyOffice(source: Office, id: string, at: number, locale: Locale, saved: readonly Office[], kind: "side" | "fork" | "short" = "fork") {
  // 専用の作業場所や予定、直前の許可、AI の会話番号を共有しない。
  const name = Array.from(stripHiddenChars(source.name)).slice(0, 48).join("");
  const base = officeT(kind === "side" ? "command.sideName" : kind === "short" ? "short.name" : "fork.name", locale, { name });
  const existing = new Set(saved.map((item) => item.name.trim()));
  let title = base;
  for (let n = 2; existing.has(title); n++) title = base + " (" + n + ")";
  const office: Office = {
    id, name: title, workspace: source.workspace,
    theme: source.theme, tagline: "", autoLevel: "ask", autoMode: false,
    departments: source.departments.map((d) => ({ ...d })),
    agentNumbers: source.agentNumbers && { ...source.agentNumbers },
    staff: source.staff.map((s) => ({ ...s })),
    ...(source.localBranch ? { localBranch: { ...source.localBranch } } : {}),
    createdAt: at, updatedAt: at,
  };
  return { office, name };
}

// 別の相談では同じプロジェクトの取りまとめ役だけを使う。送る前の下書きは永続化しない。
export function sideConversation(source: Office, run: OfficeRun, draft: string, id: string, at: number,
  locale: Locale, saved: readonly Office[]) {
  if (!id || id === source.id || !canFork(source, run) || (draft && !canCopyInstruction(draft))) return null;
  const { office, name } = copyOffice(source, id, at, locale, saved, "side");
  const lead = office.staff.find((s) => s.lead);
  if (!lead) return null;
  office.sideOrigin = { id: source.id, createdAt: source.createdAt, folderVisit: source.folderVisit };
  office.departments = [];
  office.staff = [{ ...lead, deptId: null }];
  const state = emptyRun(office);
  state.log.push({ id: id + ".origin", kind: "system", staffId: null, at,
    text: officeT("command.origin", locale, { name }) });
  return { office, state, draft };
}

export function forkConversation(source: Office, run: OfficeRun, replyId: string, id: string, at: number, locale: Locale,
  saved: readonly Office[] = []) {
  if (!id || id === source.id || !replyId || !canFork(source, run)) return null;
  const end = run.log.findIndex((m) => m.id === replyId);
  const reply = run.log[end];
  if (!reply || reply.kind !== "lead" || reply.workOnly || reply.stopped || !reply.text.trim() ||
      run.log.some((m, index) => m.id === replyId && index !== end)) return null;

  const { office, name } = copyOffice(source, id, at, locale, saved);
  office.sideOrigin = { id:source.id, createdAt:source.createdAt, folderVisit:source.folderVisit, fork:true };
  const state = emptyRun(office);
  const log: BossMessage[] = [];
  for (const m of run.log.slice(0, end + 1)) {
    // 旧版の boss には、取り消した待機列や承認の表示文も含まれる。意図を推測しない。
    if (m.workOnly || (m.kind === "boss" && (m.instruction !== true || m.manualAttachment || m.steering))) continue;
    if (m.kind !== "boss" && m.kind !== "lead" && m.kind !== "question") continue;
    log.push({ kind: m.kind, agent: m.agent, staffId: m.staffId, text: m.text, at: m.at,
      ...(m.privateQuote || containsManual(source,m.text) ? {privateQuote:true as const} : {}),
      ...(m.kind === "boss" ? { instruction: true } : {}),
      // 道具の画面は、分けた会話でも見られる（操作は元の会話からだけ）。
      ...(m.publication?.form === "app" ? { publication: { ...m.publication, other: true as const } } : {}),
      ...(m.stopped ? { stopped: true as const } : {}),
      id: id + "." + log.length, ...(m.kind === "question" ? { answered: true } : {}) });
  }
  const draft = !canQuoteLine(source,reply) ? "" : [
    officeT("fork.heading", locale),
    officeT("fork.reply", locale), quote(reply.text, 2000),
  ].join("\n");
  if (draft && !canCopyInstruction(draft)) return null;
  state.log = log.slice(1 - MAX_LOG);
  // 札が履歴から流れた後でも、この会話を消すときに画面の保存を消せるよう番号を控える。
  const screens = log.flatMap((m) => m.publication?.form === "app" ? [{ id: m.publication.id }] : []).slice(-100);
  if (screens.length) state.screens = screens;
  state.log.push({ id: id + ".origin", kind: "system", staffId: null, at,
    text: officeT("fork.origin", locale, { name }),
    ...(!run.importedChat ? { forkHistory:true as const } : {}), handoffDraft: draft || undefined });
  return { office, state, draft };
}

// 過去の依頼と返事から、手元だけで引継ぎを準備する。以前の会話へは書き込まない。
export function shortDraft(office: Office, run: OfficeRun, locale: Locale) {
  const lead = office.staff.find((s) => s.lead);
  const staff = lead && run.staff[lead.id];
  const sample = staff?.context;
  if (!lead || lead.provider !== "claude" || !staff?.cliSessionId || !canFork(office, run) ||
      staff.sessionKey !== agentSessionKey(office, lead) || !validSample(sample) || sample.tokens < LONG_INPUT ||
      new Set(run.log.map((m) => m.id)).size !== run.log.length) return null;
  const lines = turnLines(run.log).slice(-2 * sample.turns.length);
  const parts = [officeT("short.heading", locale)];
  for (const [i, pair] of sample.turns.entries()) {
    const ask = lines[i * 2], reply = lines[i * 2 + 1];
    if (!ask || !reply || !ask.id || !reply.id || ask.id !== pair.question || reply.id !== pair.reply ||
        ask.kind !== "boss" || ask.instruction !== true || ask.steering ||
        reply.kind !== "lead" || reply.staffId !== lead.id || reply.workOnly ||
        ask.privateQuote || reply.privateQuote || typeof ask.text !== "string" || typeof reply.text !== "string" ||
        !canQuote(office,stripHiddenChars(ask.text)) || !canQuote(office,stripHiddenChars(reply.text))) return null;
    parts.push(officeT("short.request", locale), quote(ask.text, 280),
      officeT("short.response", locale), quote(reply.text, 850));
  }
  const draft = parts.join("\n");
  if (!canCopyInstruction(draft)) return null;
  return { replyId: lines.at(-1)!.id, draft, tokens: sample.tokens, count: sample.turns.length };
}

// T3 Code 64fe9a63 の apps/server/src/orchestration-v2/IdleCompaction.ts を、送信のない案内に変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function handoffWindow(office: Office, run: OfficeRun) {
  const lead = office.staff.find((s) => s.lead);
  const sample = lead && run.staff[lead.id]?.context;
  const [ask, reply] = turnLines(run.log).slice(-2);
  if (!validSample(sample) || sample.tokens < LONG_INPUT || (sample.cacheMinutes !== 5 && sample.cacheMinutes !== 60) ||
      !ask || !reply || !Number.isSafeInteger(ask.at) || !Number.isSafeInteger(reply.at) ||
      ask.at <= 0 || reply.at < ask.at || ask.id !== sample.turns.at(-1)?.question || reply.id !== sample.turns.at(-1)?.reply ||
      typeof ask.text !== "string" || ask.text.trim().toLowerCase() === "/compact" || run.usage.budgetStopped) return;
  // 応答までの時間を含め、早めに見積もる。再利用の期限が分からない場合には設定しない。
  const end = ask.at + sample.cacheMinutes * 60_000;
  if (!Number.isSafeInteger(end) || end <= reply.at) return;
  return { start: end - 120_000, end, received: reply.at };
}

export function shortConversation(source: Office, run: OfficeRun, replyId: string, id: string, at: number,
  locale: Locale, saved: readonly Office[]) {
  const compact = shortDraft(source, run, locale);
  if (!compact || compact.replyId !== replyId || !id || id === source.id) return null;
  const { office, name } = copyOffice(source, id, at, locale, saved, "short");
  const state = emptyRun(office);
  state.log.push({ id: id + ".origin", kind: "system", staffId: null, at,
    text: officeT("short.origin", locale, { name }), handoffDraft: compact.draft });
  return { office, state, draft: compact.draft };
}
