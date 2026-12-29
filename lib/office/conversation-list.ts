// T3 Code 64fe9a63 の threadList.ts、threadSort.ts、Sidebar.logic.ts の分類・並べ替え・移動を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { changeTopic, topicIdentity, uniqueTopic, validGroup, type TopicGroup } from "./topic-group";
import type { AppSettings } from "../types";
import { findHiddenChars } from "../hidden-chars";
import { shareable } from "./shareable";
import { nameSearchKey } from "../display-names/store";
import { canSeparate, groupProjects } from "./projects";
import { idlePeriod, placement, type Choice, type Placement } from "./organize";
import { pullHere, validPull, type ChatPull } from "./chat-pull";
import { validTopicLinks, type TopicLink } from "./topic-links";
import type { Office, OfficeRun } from "./types";
import { repairRun, savedConversation } from "./store";

export type ListSettings = Pick<AppSettings, "chatGrouping" | "chatSort" | "chatRowDetails" |
  "chatSettleMerged" | "chatKeepPulls" | "chatHiddenTags" | "chatReminders" | "chatIdleDays" |
  "chatHideUsage" | "chatHidePulls" | "chatHideIssues" | "codexWsl" | "confirmThreadArchive" | "confirmThreadUnpin">;
export const rowDetails = ["folder", "date", "branch", "tags"] as const;
export function visibleDetails(value: ListSettings["chatRowDetails"]) {
  return Array.isArray(value) ? rowDetails.filter((detail) => value.includes(detail)) : [...rowDetails];
}
export const tagKey = (s: string) => s.normalize("NFKC").toLowerCase().trim();
export function validTopic(s: unknown): s is string {
  return typeof s === "string" && !!s.trim() && s === s.trim() && s.length <= 32
    && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s) && !findHiddenChars(s).length;
}
export function listTags(values: unknown, max: number) {
  if (!Array.isArray(values) || values.length > max || !values.every(validTopic)) return;
  const tags = new Map<string, string>();
  for (const v of values) if (!tags.has(tagKey(v))) tags.set(tagKey(v), v);
  return Array.from(tags.values());
}

type Position = { mode: Placement["mode"] | "stored"; at: number; until?: number };
export interface Arrangement {
  position?: Position;
  pull?: ChatPull;
  links?: TopicLink[];
  topic?: string;
  group?: TopicGroup;
  tags?: string[];
  unread?: boolean;
}
export const listChange = "unicrew:conversation-list";
export const listPrefix = "unicrew.chat-list.v1.";
export const listKey = (o: Office) => listPrefix + JSON.stringify([o.id, o.createdAt]);
export type Revision = { key: string; raw: string | null; value: Arrangement; failed?: boolean };

const validAt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15;
function parseArrangement(raw: string | null): Arrangement {
  if (raw === null) return {};
  const value = JSON.parse(raw) as Arrangement;
  const pos = value?.position;
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (value.pull !== undefined && !validPull(value.pull))
    || (value.links !== undefined && !validTopicLinks(value.links))
    || (value.unread !== undefined && typeof value.unread !== "boolean")
    || (value.topic !== undefined && !validTopic(value.topic))
    || (value.group !== undefined && (!value.topic || !validGroup(value.group)))
    || (value.tags !== undefined && !listTags(value.tags, 8))
    || (pos !== undefined && (!pos || !["normal", "later", "stored", "pinned", "archived"].includes(pos.mode)
      || !validAt(pos.at) || (pos.until !== undefined && !validAt(pos.until)))))
    throw new Error("INVALID_LIST_ENTRY");
  return value;
}

export function arrangement(office: Office): Revision {
  const key = listKey(office);
  try {
    const raw = localStorage.getItem(key);
    return { key, raw, value: parseArrangement(raw) };
  } catch {
    // 壊れた印で会話を隠さない。元の値を残し、保存し直さない。
    return { key, raw: null, value: {}, failed: true };
  }
}

export function revise(before: Revision, value: Arrangement): Revision | null {
  if (before.failed) return null;
  try {
    const raw = JSON.stringify(value);
    const next = parseArrangement(raw);
    if (localStorage.getItem(before.key) !== before.raw) return null;
    localStorage.setItem(before.key, raw);
    window.dispatchEvent(new Event(listChange));
    return { key: before.key, raw, value: next };
  } catch { return null; }
}

/** 全部を照合してから書く。途中で書けなければ、書いた分を元の文字列に戻して null。 */
export function reviseAll(changes: { before: Revision; value: Arrangement }[]): { before: Revision; after: Revision }[] | null {
  const done: { before: Revision; after: Revision }[] = [];
  try {
    if (changes.some(({ before }) => before.failed || localStorage.getItem(before.key) !== before.raw)) return null;
  } catch { return null; }
  for (const { before, value } of changes) {
    const after = revise(before, value);
    if (after) done.push({ before, after });
    else {
      for (const { before, after } of done.reverse()) {
        try {
          if (localStorage.getItem(after.key) !== after.raw) continue;
          if (before.raw === null) localStorage.removeItem(before.key);
          else localStorage.setItem(before.key, before.raw);
        } catch { /* 残りも戻す。 */ }
      }
      if (done.length) window.dispatchEvent(new Event(listChange));
      return null;
    }
  }
  return done;
}

export interface Receipt { changes: { before: Revision; after: Revision }[]; unfolded: string[] }
// 別の会話を開くと一覧は作り直される。10秒の間は戻せるよう、直前の整理の控えは画面の外に置く。
let receipt: Receipt | undefined;
let receiptTimer: ReturnType<typeof setTimeout> | undefined;
export const lastReceipt = () => receipt;
export function keepReceipt(next: Receipt | undefined) {
  clearTimeout(receiptTimer);
  receipt = next;
  if (next) receiptTimer = setTimeout(() => keepReceipt(undefined), 10_000);
  window.dispatchEvent(new Event(listChange));
}

/** 開いた会話の未読を外す。開いただけで直前の整理を戻せなくならないよう、控えも合わせる。 */
export function markRead(office: Office) {
  const before = arrangement(office);
  const after = before.value.unread ? revise(before, { ...before.value, unread: undefined }) : before;
  if (!after) return false;
  // 整理で未読が外れた会話でも、控えの中には未読が残っている。読んだ後に戻して、また未読にしない。
  if (receipt) receipt = { ...receipt, changes: receipt.changes.map((r) => r.after.key === before.key && r.after.raw === before.raw
    ? { before: { ...r.before, value: { ...r.before.value, unread: undefined } }, after } : r) };
  return true;
}

/** 裏で終わった会話を未読にする。タグで隠した会話は、隠したままにする。 */
export function markUnread(office: Office, settings: ListSettings) {
  const before = arrangement(office);
  if (before.value.unread || category({ latest: 0, messageAt: 0, attention: null }, before.value, settings, 0) === "hidden") return;
  revise(before, { ...before.value, unread: true });
}

/** 会話を作った直後や分けた直後に話題へ入れる。話題が無ければ何も書かない。 */
export function joinTopic(next: Office, topic: string | undefined, offices:Office[]=[], source?:Arrangement) {
  if (!topic) return true;
  const before = arrangement(next);
  const group=source?.topic===topic ? source.group && {id:source.group.id} :
    uniqueTopic(offices.map(o=>arrangement(o).value),topic);
  return group!==null && !!revise(before,changeTopic(before.value,topic,group));
}

// 畳んだ話題は見た目だけの記録。読めなくても全部開いて一覧を出す。
export const foldedTopicsKey = "unicrew.chat-topics.folded.v1";
export function readFoldedTopics(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(foldedTopicsKey) ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch { return []; }
}
export function saveFoldedTopics(keys: string[]) {
  try { localStorage.setItem(foldedTopicsKey, JSON.stringify(keys.slice(-200))); }
  catch { /* 保存できなくても、この画面では畳んだままにする。 */ }
}

/**
 * 整理で無くなった話題の畳んだ印を、会話が移った新しい名前へ引き継ぐ。
 * 移った先が前からある話題なら、その開け閉めを変えない。動かした印の元の名前は、元に戻すとき用に unfolded で返す。
 */
export function moveFolds(folded: string[], rows: Pick<ConversationRow, "revision">[], changes: { before: Revision; value: Arrangement }[]) {
  const key = topicIdentity;
  const old = new Map(rows.map(({ revision }) => [revision.key, key(revision.value)]));
  for (const { before } of changes) old.set(before.key, key(before.value));
  const next = new Map(old);
  for (const { before, value } of changes) next.set(before.key, key(value));
  const was = new Set(old.values()), is = new Set(next.values());
  const unfolded: string[] = [];
  const kept = folded.flatMap((topic) => {
    if (!was.has(topic) || is.has(topic)) return [topic];
    const to = new Set(changes.filter(({ before }) => key(before.value) === topic).map(({ value }) => key(value)).filter(Boolean));
    const [name] = to;
    unfolded.push(topic);
    return to.size === 1 && !was.has(name) ? [name] : [];
  });
  return { folded: Array.from(new Set(kept)), unfolded };
}

export interface Activity {
  latest: number;
  messageAt: number;
  attention: "waiting" | "working" | null;
  unknown?: boolean;
  /** いまの（最後の）仕事の題。最初の指示の1行目。秘密を含むと判定した指示からは作らない */
  job?: string;
  /** 作業中の担当（取りまとめ役が先）。job は取りまとめ役が付けた仕事名 */
  crew?: { id: string; job?: string }[];
}

const LIST_TITLE_MAX = 60;
/** 一覧の行の題：本人が付けた題 > いまの仕事の題 > 前からの題。どれも無ければ undefined（呼ぶ側が「新しい会話」を出す） */
export function listTitle(office: Office, state: Pick<Activity, "job">): string | undefined {
  return office.userTitle?.trim() || state.job || office.name.trim() || undefined;
}

/** いまの（最後の）仕事の題。一覧の行と会話の見出しで同じものを使う。
 *  0.10.2 までの保存は「出してよいか」の結果（titlePrivate）を持たないので、題そのものを確かめてから出す。 */
export function currentJobTitle(run: { usage?: { title?: unknown; titlePrivate?: unknown } } | null | undefined): string | undefined {
  const title = run?.usage?.title;
  if (typeof title !== "string" || run?.usage?.titlePrivate === true || !shareable(title)) return undefined;
  return firstLine(title);
}

function firstLine(text: string | undefined): string | undefined {
  const line = text?.split(/\r?\n/).map((v) => v.replace(/\s+/g, " ").trim()).find(Boolean);
  return line ? Array.from(line).slice(0, LIST_TITLE_MAX).join("") : undefined;
}
export function activity(office: Office, run: OfficeRun | null): Activity {
  const base = validAt(office.updatedAt) ? office.updatedAt : office.createdAt;
  if (!run) return { latest: base, messageAt: 0, attention: null };
  const last = [run.log.at(-1), ...Object.values(run.threads ?? {}).map((lines) => lines.at(-1))];
  const messageAt = Math.max(0, ...last.map((v) => validAt(v?.at) ? v.at : 0));
  const waiting = !!run.approval || !!run.permissions.length || run.log.some((m) => m.kind === "question" && !m.answered)
    || run.rewind?.files === "unknown" || run.routineResults?.[0]?.state === "waiting"
    || Object.values(run.staff).some((s) => s.status === "waiting" && !run.awaiting.length);
  const working = !canSeparate(run) || !!run.reports.length || (!!run.limitWait && !run.limitWait.claimedAt) || run.routineResults?.[0]?.state === "running";
  const job = currentJobTitle(run);
  const crew = office.staff.filter((s) => run.staff[s.id]?.status === "working")
    .sort((a, b) => Number(!!b.lead) - Number(!!a.lead))
    .map((s) => ({ id: s.id, ...(run.staff[s.id]?.job ? { job: run.staff[s.id]!.job } : {}) }));
  return { latest: messageAt || base, messageAt, attention: waiting ? "waiting" : working ? "working" : null,
    ...(job ? { job } : {}), ...(crew.length ? { crew } : {}) };
}

function readActivity(office: Office, raw: string): Activity {
  try {
    const run = repairRun(JSON.parse(raw), office);
    if (run) return activity(office, run);
  } catch { /* 状態を判定できない会話は一覧に残す。 */ }
  return { ...activity(office, null), unknown: true };
}

// 前に読んだ結果。保存の文字列と会話の情報（名簿・時刻を含む全部）が1字も変わっていないときだけ使う。
// 結果は時刻・表示言語・設定に左右されない（左右される物を repairRun や activity に足すなら、ここの照合にも足す）。
const readings = new Map<string, { raw: string; office: string; value: Activity }>();
/** 一覧から消えた会話の分を忘れる。消した会話の本文をメモリに残さない（持つのは一覧にある会話の1件ずつだけ）。 */
export function forgetReadings(offices: Office[]) {
  const ids = new Set(offices.map((o) => o.id));
  for (const id of Array.from(readings.keys())) if (!ids.has(id)) readings.delete(id);
}

// 表示だけのために他の会話を再開したり、編集中の会話の保存基準を変えたりしない。
/** 同じ記録なら前と同じ物を返す。受け取った側で書き換えない。 */
export function storedActivity(office: Office): Activity {
  const raw = savedConversation(office);
  if (!raw) {
    readings.delete(office.id);
    return raw === null ? activity(office, null) : { ...activity(office, null), unknown: true };
  }
  const about = JSON.stringify(office);
  const before = readings.get(office.id);
  if (before && before.raw === raw && before.office === about) return before.value;
  const value = readActivity(office, raw);
  readings.set(office.id, { raw, office: about, value });
  return value;
}

export function positionFor(choice: Choice | "stored", now: number, settings: ListSettings): Position {
  return { ...(choice === "stored" ? { mode: choice } : placement(choice, now, settings.chatReminders)), at: now };
}

export const foldedSections = ["later", "archived", "stored", "hidden"] as const;
export const sections = ["waiting", "working", "pinned", "active", ...foldedSections] as const;
type Section = typeof sections[number];
export function category(state: Activity, value: Arrangement, settings: ListSettings, now: number, office?: Office): Section {
  if (state.unknown) return "active";
  if (state.attention) return state.attention;
  const pos = value.position;
  if (pos?.mode === "pinned") return "pinned";
  if (value.unread) return "active";
  const hidden = listTags(settings.chatHiddenTags, 128);
  if (hidden?.length && value.tags?.some((tag) => hidden.some((hide) => tagKey(hide) === tagKey(tag)))) return "hidden";
  if (pos && pos.at >= state.messageAt) {
    if (pos.mode === "stored" || pos.mode === "archived") return pos.mode;
    if (pos.mode === "later" && (pos.until === undefined || pos.until > now)) return "later";
  }
  const pull = office && pullHere(office, value.pull);
  if (pull?.state === "open" && settings.chatKeepPulls === true) return "active";
  if (pull?.state === "merged" && pull.mergedAt && pull.mergedAt <= now && settings.chatSettleMerged !== false &&
      pull.mergedAt > Math.max(office!.createdAt, state.messageAt, pos?.at ?? 0)) return "archived";
  const period = idlePeriod(settings.chatIdleDays);
  const from = Math.max(state.messageAt, pos?.mode === "normal" ? pos.at : 0);
  if (pos?.mode === "later" && pos.until && now - pos.until < 86_400_000) return "active";
  return period > 0 && state.messageAt && now - from >= period ? "archived" : "active";
}

export interface ConversationRow {
  office: Office;
  project: string;
  folder: string | null;
  activity: Activity;
  revision: Revision;
  section: Section;
}

/** 話題の見出しの下に並ぶ会話なら、その話題の照合用の名前。ほかの欄と「まとめずに表示」では空。 */
export function topicOf(row: Pick<ConversationRow, "section" | "revision">, settings: ListSettings) {
  const topic = row.revision.value.topic;
  return row.section === "active" && settings.chatGrouping !== "flat" && topic ? topicIdentity(row.revision.value) : "";
}

/** 「あとで表示」の時刻が来て戻り、まだやり取りの無い会話。畳んだ話題の中でも行を出す。 */
export function isReminded({ section, activity, revision: { value: { position } } }: Pick<ConversationRow, "section" | "activity" | "revision">, now: number) {
  return section === "active" && position?.mode === "later" && position.until !== undefined
    && position.until <= now && position.at >= activity.messageAt;
}

export function orderChats(offices: Office[], info: (o: Office) => { activity: Activity; revision: Revision; overrides?: Pick<ListSettings, "chatIdleDays" | "chatKeepPulls" | "chatSettleMerged"> },
  settings: ListSettings, now: number, locale: string) {
  const rows: ConversationRow[] = [];
  for (const project of groupProjects(offices)) for (const office of project.conversations) {
    const { activity, revision, overrides } = info(office);
    const section = category(activity, revision.value, overrides ? { ...settings, ...overrides } : settings, now, office);
    rows.push({ office, project: project.id, folder: project.workspace, activity, revision, section });
  }
  const stamp = (row: ConversationRow) => settings.chatSort === "created" ? row.office.createdAt : row.activity.latest;
  rows.sort((a, b) => {
    if (a.section !== b.section) return sections.indexOf(a.section) - sections.indexOf(b.section);
    if (a.section === "later" && b.section === "later")
      return (a.revision.value.position?.until ?? Infinity) - (b.revision.value.position?.until ?? Infinity) || stamp(b) - stamp(a);
    if (settings.chatSort === "title") return a.office.name.localeCompare(b.office.name, locale, { numeric: true });
    return stamp(b) - stamp(a);
  });
  const sorted: ConversationRow[] = [];
  for (const section of sections) {
    // 話題は別のプロジェクトの会話も1つに集める。話題の束を先に、残りはプロジェクトごと。
    const topics = new Map<string, ConversationRow[]>(), projects = new Map<string, ConversationRow[]>();
    for (const row of rows) if (row.section === section) {
      const topic = topicOf(row, settings);
      const group = topic ? topics : projects;
      const key = topic || (section !== "active" || settings.chatGrouping === "flat" ? "" : row.project);
      if (!group.has(key)) group.set(key, []);
      group.get(key)!.push(row);
    }
    for (const group of [topics, projects]) for (const bucket of group.values()) sorted.push(...bucket);
  }
  return sorted;
}

export function matchesLabels(value: Arrangement, query: string) {
  return [value.topic, ...value.tags ?? []].some((x) => x && nameSearchKey(x).includes(query));
}

export function jumpId(ids: string[], current: string, direction: number | "previous" | "next") {
  if (typeof direction === "number") return ids[direction - 1] ?? null;
  const at = ids.indexOf(current);
  if (at === -1) return null;
  return ids[at + (direction === "next" ? 1 : -1)] ?? null;
}

/** 会話の本文の欄（送る文を書く所）。検索・名前の変更・差し戻しの理由などは含めない。 */
export function inChatComposer(target: EventTarget | null): target is HTMLTextAreaElement {
  return target instanceof HTMLTextAreaElement && !!target.closest("dialog, [data-chat-composer]")?.matches("[data-chat-composer]");
}

export function listShortcut(event: KeyboardEvent) {
  const composing = inChatComposer(event.target);
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.altKey
    || event.ctrlKey === event.metaKey || (event.target instanceof Element && !composing &&
      event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],.xterm,[data-key-region=terminal]"))) return null;
  if (event.shiftKey) return event.key === "[" || event.key === "{" ? "previous"
    : event.key === "]" || event.key === "}" ? "next" : null;
  if (/^[1-9]$/.test(event.key)) return Number(event.key);
  // 書いている間の Ctrl+Z は、文字の取り消しに使う。開いたときに入れただけのカーソル（useComposerFocus.ts）は、書いている途中と見なさない。
  const writing = composing && !(event.target as HTMLElement).hasAttribute("data-untouched");
  return event.key.toLowerCase() === "z" && !writing ? "undo" : null;
}
