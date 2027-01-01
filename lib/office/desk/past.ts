import { getLocale, t } from "../../i18n";
import { orderThreadsForSidebar } from "../../past-list";
import { ROW_TEXT, type ChatHead, type ChatRow, type ListHead, type ListRow, type Table } from "../../remote/desk/contract";
import type { Message, Thread } from "../../types";
import { agentTitle } from "../agents";
import { shareable } from "../shareable";
import { placeMark } from "./places";
import type { DeskSource } from "./source";
import { count, head, hidden, idOf, words } from "./text";

/** 前の版で作った会話（PC の「過去の会話」）。読むだけで、続きは頼めない。番号には印を付け、いまの会話と混ざらないようにする。 */
const MARK = "past-";
const markOf = (thread: Thread) => MARK + thread.id;
/** 発言を書き換えない記録なので、行の番号は並びの順でよい（古い記録には、番号が重なる物がある）。 */
const rowOf = (index: number) => "m" + index;

const title = (thread: Thread) => {
  const text = thread.title.trim() || t("sidebar.pastConversations");
  return shareable(text) ? head(text, 200) : hidden();
};
const agentsOf = (thread: Thread) => [...new Set(thread.messages.flatMap(({ role, provider }) => role === "assistant" && provider ? [provider] : []))];

/** PC の画面に出ている文。添付は名前だけで、中身は PC から出さない。 */
function said({ content, blocks, attachments }: Message) {
  const text = content || blocks?.flatMap((block) => block.kind === "text" ? [block.text] : []).join("\n\n") || "";
  const names = attachments?.map(({ name }) => t("past.attachment", { name })).join("\n");
  return [text, names].filter((part) => part?.trim()).join("\n\n") || words("（文はありません）", "(No text)");
}
const secret = (message: Message, text: string) => !!message.privateQuote || !shareable(text);

function row(message: Message, thread: Thread): ChatRow {
  const text = said(message), hide = secret(message, text);
  const base = { text: hide ? hidden() : head(text, ROW_TEXT), at: Number.isFinite(message.createdAt) ? message.createdAt : thread.createdAt,
    ...(hide ? { hidden: true as const } : text.length > ROW_TEXT ? { cut: true as const } : {}) };
  return message.role === "user" ? { kind: "me", ...base } : { kind: "say", by: agentTitle(message.provider, t("past.assistant")), ...base };
}

// 記録は書き換わらない（消すと別の一覧になる）。開いている間、同じ発言の検査を毎秒しない。
const built = new WeakMap<Thread, { locale: string; rows: [string, ChatRow][] }>();
function rowsOf(thread: Thread) {
  const known = built.get(thread), locale = getLocale();
  if (known?.locale === locale) return known.rows;
  const rows = thread.messages.map((message, index): [string, ChatRow] => [rowOf(index), row(message, thread)]);
  built.set(thread, { locale, rows });
  return rows;
}

export const pastOf = (source: DeskSource, id: unknown) =>
  idOf(id) && id.startsWith(MARK) ? source.past().find((thread) => markOf(thread) === id) : undefined;

/** PC の「過去の会話」と同じ順。しまった会話も入れる。 */
export function pastTable(source: DeskSource, limit: number, project?: string): Table<ListHead, ListRow> {
  const all = orderThreadsForSidebar(source.past(), true).map(({ thread }) => thread)
    .filter((thread) => idOf(markOf(thread)) && (!project || placeMark(thread.workspace) === project));
  const rows = all.slice(0, count(limit, 2000)).map((thread): [string, ListRow] => [markOf(thread),
    { title: title(thread), project: placeMark(thread.workspace), section: "past", state: "idle", at: thread.updatedAt, agents: agentsOf(thread) }]);
  return { head: { waiting: 0, counts: { past: all.length }, more: all.length > rows.length }, order: rows.map(([id]) => id), rows: Object.fromEntries(rows) };
}

export function pastChat(thread: Thread, limit: number): Table<ChatHead, ChatRow> {
  const all = rowsOf(thread), rows = all.slice(-limit), provider = agentsOf(thread).at(-1);
  return { head: { title: title(thread), project: placeMark(thread.workspace), agent: { provider: provider ?? "", name: agentTitle(provider, t("past.assistant")) },
    level: "ask", send: "no", hold: "past", busy: false, can: [], files: null, team: [], asks: [], older: rows.length < all.length },
    order: rows.map(([id]) => id), rows: Object.fromEntries(rows) };
}

export const pastRows = rowsOf;
/** 長い発言の全文。 */
export function pastText(thread: Thread, id: unknown) {
  const message = thread.messages.find((_, index) => rowOf(index) === id), text = message && said(message);
  return message && text && !secret(message, text) ? text : undefined;
}
