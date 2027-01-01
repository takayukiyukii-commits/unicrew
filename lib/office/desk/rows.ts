import { getLocale } from "../../i18n";
import { projectPreferences } from "../../project-preferences";
import { ROW_TEXT, type ChatRow, type ListHead, type ListRow, type Section, type Table, type Watch } from "../../remote/desk/contract";
import { agentName, stampedName } from "../agents";
import { activity, arrangement, listTitle, orderChats, storedActivity, type Activity, type ConversationRow } from "../conversation-list";
import { emptyRun, leadOf, waitingForBoss } from "../engine";
import { officeT } from "../i18n";
import { allOlder, olderRows, rowKey } from "../older-rows";
import { approvalId } from "../owner-ready";
import type { ImportedLine } from "../imported-chat";
import { repairRun, savedConversation } from "../store";
import type { BossMessage, Office, OfficeRun, ThreadLine } from "../types";
import { placeOf } from "./places";
import type { DeskSource } from "./source";
import { clean, count, head, hidden, idOf, lineOf, visible, words } from "./text";

/** 一覧の1行に要る事だけ。会話の本文は持たない。 */
interface Facts { state: Activity; asks: number; since?: number; team?: { done: number; all: number } }
export type Listed = ConversationRow & { facts: Facts };

const running = new WeakMap<OfficeRun, Facts>();
function runFacts(office: Office, run: OfficeRun): Facts {
  const known = running.get(run);
  if (known) return known;
  const state = activity(office, run), since = run.usage.activeSince;
  const crew = office.staff.flatMap((staff) => staff.lead ? [] : [run.staff[staff.id]?.status ?? "idle"]).filter((status) => status !== "idle");
  const facts: Facts = { state, asks: waitingForBoss(run), ...(state.attention === "working" ? {
    ...(since ? { since } : {}),
    ...(crew.length ? { team: { done: crew.filter((status) => status === "done").length, all: crew.length } } : {}),
  } : {}) };
  running.set(run, facts);
  return facts;
}

// 保存した文字が同じあいだは、停止中の会話を毎秒読み直さない。別の窓の保存・再開・表示言語の変更は、その場で出す。
const stored = new WeakMap<Office, { raw: string | null | undefined; facts: Facts }>();
function storedFacts(office: Office): Facts {
  const raw = savedConversation(office), known = stored.get(office);
  if (known && known.raw === raw) return known.facts;
  const state = storedActivity(office);
  const run = state.attention === "waiting" ? closedRun(office, raw) : undefined;
  const facts: Facts = { state, asks: run ? waitingForBoss(run) : 0 };
  stored.set(office, { raw, facts });
  return facts;
}

const opened = new Map<string, { office: Office; raw: string; run: OfficeRun | undefined }>();
const KEEP = 4;
/** 画面にも裏にも出ていない会話の記録。読めなければ undefined（新しい会話として扱わない）。 */
export function closedRun(office: Office, raw = savedConversation(office)): OfficeRun | undefined {
  if (raw === undefined) return;
  if (raw === null) return emptyRun(office);
  const known = opened.get(office.id);
  if (known?.raw === raw && known.office === office) return known.run;
  let run: OfficeRun | undefined;
  try {
    const next = repairRun(JSON.parse(raw), office);
    if (next?.officeId === office.id) run = next;
  } catch { /* 壊れた記録には何も入れない。PC で開いて直してもらう。 */ }
  opened.delete(office.id);
  opened.set(office.id, { office, raw, run });
  for (const id of opened.keys()) {
    if (opened.size <= KEEP) break;
    opened.delete(id);
  }
  return run;
}

/** 先頭の行に、前の行の鍵（after）が無い会話。移した行が残っているかを、1回だけ確かめる。 */
const checked = new Map<string, boolean>();
/** 本体（新しい200行）より前の行を、この PC に残してあるか。分かるまでは「無い」で、分かったら次の表で直る。 */
export function hasOlder(office: Office, { log: [first] }: OfficeRun): boolean {
  if (!first) return false;
  if (first.after) return true;
  const key = office.id + " " + rowKey(first);
  if (!checked.has(key)) {
    checked.set(key, false);
    void olderRows(office.id, first, 0).then(({ more }) => { checked.set(key, more); }, () => { /* つながりの無い会話は、移した行も無い */ });
  }
  return checked.get(key)!;
}

/** 続けて読む間、最後に読んだ会話の分だけ手元に置く。会話の設定（担当の個別の指示）が変わったら読み直す。 */
let older: { office: Office; first: string; rows: BossMessage[] } | undefined;
/** 本体より前の行の全部。置き場を読めないときは投げる（「もう無い」と混ぜない）。 */
export async function olderLog(office: Office, { log: [first] }: OfficeRun): Promise<BossMessage[]> {
  if (!first) return [];
  const key = rowKey(first);
  if (older?.office !== office || older.first !== key) {
    const rows = await allOlder(office.id, first).catch((error) => {
      if (first.after) throw error;
      return [];
    });
    older = { office, first: key, rows };
  }
  return older.rows;
}

/** 見ている端末が無くなったら、読んだ会話の中身を手放す。 */
export const forgetClosed = () => { opened.clear(); checked.clear(); older = undefined; };

/** PC の一覧と同じ区分・同じ順番。 */
export function listChats(source: DeskSource, now = Date.now()): Listed[] {
  const facts = new Map<string, Facts>();
  return orderChats(source.list().filter((office) => idOf(office.id) && !!leadOf(office)), (office) => {
    const chat = source.chat(office);
    const item = chat ? runFacts(office, chat.run) : storedFacts(office);
    facts.set(office.id, item);
    return { activity: item.state, revision: arrangement(office), overrides: projectPreferences(office) };
  }, source.settings(), now, getLocale()).map((row) => ({ ...row, facts: facts.get(row.office.id)! }));
}

const shown = new WeakMap<Office, Map<string, string>>();
/** 毎秒の一覧で、同じ題を何度も調べない。 */
function label(office: Office, text: string) {
  let known = shown.get(office);
  if (!known) shown.set(office, known = new Map());
  const key = getLocale() + text;
  let value = known.get(key);
  if (value === undefined) {
    if (known.size > 8) known.clear();
    known.set(key, value = head(visible(office, text), 200));
  }
  return value;
}
/** PC の一覧と会話の見出しに出ている題。 */
export const titleOf = (office: Office, state: Pick<Activity, "job">) =>
  label(office, listTitle(office, state) ?? officeT("project.new", getLocale()));

function listRow({ office, activity: state, revision: { value }, section, facts }: Listed): ListRow {
  const position = value.position;
  return {
    title: titleOf(office, state), project: placeOf(office), section,
    state: state.unknown ? "problem" : state.attention ?? "idle", at: state.latest,
    ...(facts.since ? { since: facts.since } : {}),
    ...(value.unread ? { unread: true as const } : {}),
    ...(position?.mode === "pinned" ? { pin: true as const } : {}),
    ...(section === "later" && position?.until ? { until: position.until } : {}),
    ...(value.topic ? { topic: label(office, value.topic) } : {}),
    ...(facts.asks ? { asks: facts.asks } : {}),
    agents: [...office.staff].sort((a, b) => Number(!!b.lead) - Number(!!a.lead)).map((staff) => staff.provider),
    ...(facts.team ? { team: facts.team } : {}),
  };
}

const USUAL: Section[] = ["waiting", "working", "pinned", "active", "later", "archived"];
export function listTable(source: DeskSource, what: Extract<Watch, { ch: "list" }>): Table<ListHead, ListRow> {
  const sections = what.sections ?? USUAL, limit = count(what.limit, 2000);
  const past = source.past().length, counts: ListHead["counts"] = past ? { past } : {}, order: string[] = [], rows: Record<string, ListRow> = {};
  let waiting = 0, all = 0;
  for (const item of listChats(source)) {
    if (what.project && placeOf(item.office) !== what.project) continue;
    counts[item.section] = (counts[item.section] ?? 0) + 1;
    waiting += item.facts.asks;
    if (!sections.includes(item.section) || ++all > limit) continue;
    order.push(item.office.id);
    rows[item.office.id] = listRow(item);
  }
  return { head: { waiting, counts, more: all > limit }, order, rows };
}

// 分類できない失敗の細かい中身は、PC の外に出さない。止まったことと次の一手だけを知らせる。
const FAILURES: Record<string, [ja: string, en: string, next?: "retry" | "pc"]> = {
  login: ["AIのログインが切れています。", "The AI is signed out.", "pc"],
  limit: ["AIの使用量が上限に達しました。", "The AI has reached its usage limit."],
  network: ["ネットワークにつながらず、AIが止まりました。もう一度送ると続けられます。", "The AI stopped because of a network problem. Send your request again to continue.", "retry"],
  model: ["選んだモデルを使えませんでした。ほかのAIかモデルを選んでください。", "The selected model is not available. Choose another AI or model."],
  missing: ["このAIのソフトがPCに入っていません。", "This AI is not installed on your PC.", "pc"],
  stopped: ["AIが途中で止まりました。もう一度送ると続けられます。", "The AI stopped before finishing. Send your request again to continue.", "retry"],
};

const NOTE = 600;
/** アプリの知らせ。PC の会話に出ている物と同じ。 */
function noteRow(office: Office, line: BossMessage): ChatRow {
  if (line.failure || line.agentStopped) {
    const [ja, en, next] = FAILURES[line.failure ?? "stopped"] ?? FAILURES.stopped;
    return { kind: "note", text: words(ja, en), at: line.at, problem: true, ...(next ? { next } : {}) };
  }
  if (line.privateQuote || !clean(office, line.text)) return { kind: "note", text: hidden(), at: line.at };
  // 枝分かれ・巻き戻し・取り込みの知らせには、元の会話の写しが続く。端末には最初の1行だけ出す
  const quoted = line.handoffDraft !== undefined || line.rewindDraft !== undefined || !!line.forkHistory || !!line.mergedReply;
  const text = quoted ? line.text.trim().split(/\r?\n/)[0] : line.text;
  return { kind: "note", text: head(text, quoted ? 200 : NOTE), at: line.at };
}

function logRow(office: Office, line: BossMessage): ChatRow | undefined {
  if (!line.text.trim() || line.workOnly) return;
  if (line.kind === "system") return noteRow(office, line);
  const hide = !!line.privateQuote || !clean(office, line.text);
  const base = { text: hide ? hidden() : head(line.text, ROW_TEXT), at: line.at,
    ...(hide ? { hidden: true as const } : line.text.length > ROW_TEXT ? { cut: true as const } : {}) };
  if (line.kind === "boss") return { kind: "me", ...base };
  const work = line.work;
  return { kind: "say", by: stampedName(line.agent, agentName(office, leadOf(office))), ...base, ...(line.stopped ? { stopped: true as const } : {}),
    ...(work ? { work: { ms: work.ms, tools: work.total ?? work.tools.length, failed: work.failures ?? work.tools.filter((tool) => tool.error).length } } : {}) };
}

function jobRow(office: Office, staffId: string, line: ThreadLine): ChatRow | undefined {
  if (line.role !== "in" && line.role !== "out") return;
  const staff = office.staff.find((member) => member.id === staffId);
  return { kind: "job", staff: staffId, name: agentName(office, staff), at: line.at,
    phase: line.role === "in" ? "given" : line.stopped ? "stopped" : "reported",
    title: line.role === "in" && !line.privateQuote ? head(visible(office, line.text), 60) : "" };
}

const IMPORTED = "import:";
/** ほかのアプリや AI から取り込んだ発言。時刻の無い物は、会話を始めた時刻にそろえる。 */
function importedRow(office: Office, line: ImportedLine): ChatRow {
  const hide = !!line.privateQuote || !clean(office, line.text), at = line.createdAt ? Date.parse(line.createdAt) : office.createdAt;
  const base = { text: hide ? hidden() : head(line.text, ROW_TEXT), at, ...(hide ? { hidden: true as const } : line.text.length > ROW_TEXT ? { cut: true as const } : {}) };
  return line.role === "user" ? { kind: "me", ...base } : { kind: "say", by: officeT("importChat.assistant", getLocale()), ...base };
}

// 記録の行は書き換わらない（変わるときは別の物になる）。鍵や個別の指示の検査を、同じ行に毎秒掛けない。
const built = new WeakMap<object, { office: Office; locale: string; text: string; row: ChatRow | undefined }>();
function once<T extends BossMessage | ThreadLine | ImportedLine>(office: Office, line: T, make: () => ChatRow | undefined) {
  const known = built.get(line), locale = getLocale();
  if (known?.office === office && known.locale === locale && known.text === line.text) return known.row;
  const row = make();
  built.set(line, { office, locale, text: line.text, row });
  return row;
}

/**
 * 会話の行を、PC の会話と同じ順に。担当の行は、起きた時刻で間に入れる。担当の全文は、本人がその担当を開いたときだけ渡す。
 * before＝本体より前の行。"unread" は「あるが、まだ読んでいない」で、それと混ざって並ぶ物（前の担当の行・取り込んだ履歴）もまだ出さない。
 */
export function chatRows(office: Office, run: OfficeRun, before: BossMessage[] | "unread" = []): [string, ChatRow][] {
  const rows: { id: string; row: ChatRow; order: number }[] = [];
  const add = (id: string, row: ChatRow | undefined, order?: number) => { if (row) rows.push({ id, row, order: order ?? row.at }); };
  // PC の時計が戻っても、会話の順は変えない
  let now = 0;
  for (const line of before === "unread" ? run.log : [...before, ...run.log]) {
    now = Math.max(now, line.at);
    if (lineOf(line.id)) add(line.id, once(office, line, () => logRow(office, line)), now);
  }
  const from = before === "unread" ? run.log[0]?.at ?? 0 : 0;
  for (const staff of office.staff) {
    if (staff.lead) continue;
    for (const line of run.threads?.[staff.id] ?? []) if (line.at >= from && lineOf(line.id)) add("job:" + line.id, once(office, line, () => jobRow(office, staff.id, line)));
  }
  const last = run.log.at(-1)?.at ?? office.updatedAt, lead = leadOf(office)!;
  // 書いている途中の返事。鍵などの断片を出さないよう、最後の行は書き終わるまで出さない
  const draft = run.busy ? run.staff[lead.id]?.draft ?? "" : "", part = draft.slice(0, Math.max(0, draft.lastIndexOf("\n")));
  const end = now || last;
  if (part.trim() && clean(office, draft)) add("open:" + lead.id, { kind: "say", by: agentName(office, lead), text: head(part, ROW_TEXT), at: last, open: true }, end);
  if (run.limitWait && !run.limitWait.claimedAt) add("note:limit", { kind: "note", at: last,
    text: words("AIの使用量が上限に達したため、使えるようになるのを待っています。", "Waiting until the AI's usage limit resets.") }, end);
  const lost = approvalId(run) ? undefined : run.approval;
  if (lost) {
    // 仕事が止まり、もう返事を渡せない確認。中身は読めるように残し、続きは入力欄から頼んでもらう
    add(lost.id, { kind: "say", by: agentName(office, office.staff.find((staff) => staff.id === lost.staffId)), at: lost.at,
      text: head(visible(office, [lost.title, lost.body].filter(Boolean).join("\n\n")), ROW_TEXT) });
    add("note:approval", { kind: "note", at: last, problem: true, next: "resume",
      text: words(`PCのUNICREWが閉じて仕事が止まったため、「${label(office, lost.title)}」への返事は渡せません。進めてよいときも、直してほしいときも、続きをもう一度頼んでください。`,
        `This work stopped when UNICREW closed on your PC, so a reply to "${label(office, lost.title)}" can no longer be delivered. Ask again to continue, whether you approve it or want changes.`) }, end);
  } else if (!run.busy && run.interruption) add("note:stopped", { kind: "note", at: last, problem: true, next: "resume",
    text: words("PCのUNICREWが閉じたため、前の作業は途中で止まっています。続きを頼むと、いまの状態を確かめてから進めます。",
      "Your earlier task stopped when UNICREW closed on your PC. Ask to continue and the AI will check the current state first.") }, end);
  const sorted = rows.sort((a, b) => a.order - b.order).map(({ id, row }): [string, ChatRow] => [id, row]);
  // 取り込んだ履歴は、PC と同じに、いつも会話の前に置く
  const imported = before === "unread" ? [] : run.importedChat?.messages ?? [];
  if (!imported.length) return sorted;
  return [...imported.map((line, i): [string, ChatRow] => [IMPORTED + i, once(office, line, () => importedRow(office, line))!]),
    ["note:imported", { kind: "note", at: office.createdAt, text: words(`ここまでは、取り込んだ履歴（${imported.length}件）です。`, `Everything above is imported history (${imported.length} messages).`) }], ...sorted];
}

/** 長い行の全文。端末に出せない文なら undefined。 */
export function rowText(office: Office, run: OfficeRun, id: unknown): string | undefined {
  const line = typeof id === "string" && id.startsWith(IMPORTED) ? run.importedChat?.messages.find((_, i) => IMPORTED + i === id) :
    run.log.find((item) => item.id === id && !item.workOnly && item.kind !== "system");
  return line && !line.privateQuote && clean(office, line.text) ? line.text : undefined;
}

/** 返事までに使った道具の行。 */
export function workLines(office: Office, line: BossMessage) {
  return (line.work?.tools ?? []).map((tool) => ({ text: head(visible(office, tool.text), 400), ...(tool.error ? { error: true as const } : {}) }));
}
