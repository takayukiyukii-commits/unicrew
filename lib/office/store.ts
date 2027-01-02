import { ifConversationClosed } from "../routine-delivery";
import { noticeView } from "./notice-view";
import { agentStamp, numberAgents, rosterKey } from "./agents";
import { cleanJobName } from "./job-name";
import { readInterruption } from "./turn-context";
import { readGoal } from "./local-goal";
import { readContinuation } from "./continue-after-close";
import { markPaused, restorePaused } from "./paused-requests";
import { readWaitingFiles } from "./waiting-files";
import { readDeferredAsks, repairJobs, repairLeadTurn } from "./jobs";
import { readAsks } from "./asks";
/**
 * 会社（Office）と、その「いま」（OfficeRun）の保存。
 *
 * 置き場所は localStorage。会社の名簿は小さく、「いま」は件数に上限がある（engine.ts）。
 * 🚨 保存が失敗しても画面は止めない（保存できなかったことを返し、画面が知らせる）。
 * 🚨 読めなかった保存は、消さずに `<キー>.broken` に残す（空の内容で上書きして、直す手がかりを失わないため）。
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { chatPreferenceHead } from "../project-preferences";
import { forgetScreens } from "../mcp-apps/screen";
import { dropPapers } from "./desk/papers";
import { readWorkDetails } from "./work-details";
import { removingWorktree } from "../worktree-window";
import { readResults } from "./routine-history";
import { readClaudeBaseline } from "./claude-counts";
import { canSeparate, groupProjects, type Project } from "./projects";
import type { Locale } from "../i18n";
import { ASK_DETAIL_MAX } from "./ask-text";
import { maskStoredAutoText, maskStoredNotice, maskStoredToolName } from "./secret-mask";
import { restoreImportedChat } from "./imported-chat";
import { BOSS_PREFIX, emptyRun, emptyStaffRuntime, MAX_AUTO_LOG, MAX_THREAD_LINES, MAX_WORK_TOOLS, reconcileRun } from "./engine";
import { ordinaryQuestion } from "./ordinary-question";
import { readLimitWait } from "./limit-wait";
import { validBudget } from "./token-budget";
import { isOid, transcript, type RewindCopy } from "./rewind";
import { readShortUsage } from "../short-text";
import { readHistory, readLimits } from "./usage";
import { usageRetention } from "./usage-options";
import { restoreDeviceMove } from "./device-receipt";
import { moveOlder, pruneOlder, removeOlder } from "./older-rows";
import type { Office, OfficeRun, TurnWork } from "./types";

export const OFFICES_KEY = "unicrew.offices.v1";
export const PROJECTS_KEY = "unicrew.projects.v1";
const ACTIVE_KEY = "unicrew.projects.active.v1";
export const PROJECT_RUN = "unicrew.projects.run.v1.";
export const RUN_PREFIX = "unicrew.office.run.v1.";
/** 取り込み済みの旧会社の番号 → そのときの旧「いま」の印。新しい一覧から消えても残す（本人が消した会話を戻さないため）。 */
const IMPORTED_KEY = "unicrew.projects.imported.v1";

/** 読めなかった保存（壊れた記録）を、消さずに別の名前で残した先。画面で知らせるために覚えておく。 */
const broken: string[] = [];
export function brokenStores(): string[] {
  return [...broken];
}

/**
 * 読む。保存が無ければ null。🚨 中身が壊れていて読めないときは、元の文字を別の名前で残してから null を返す
 * （このあと空の内容で上書きされても、直す手がかりが残るように）。
 */
function read<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    if (raw) keepBroken(key, raw);
    else guarded.add(key);
    return null;
  }
}

/** 控えを書けなかった保存先。ここには上書きしない（元の文字を失わないため。画面は「保存できていない」と知らせる） */
const guarded = new Set<string>();

function keepBroken(key: string, raw: string): void {
  const backup = `${key}.broken`;
  try {
    // 前に残した控えは上書きしない（最初に壊れたときの中身がいちばん大事）
    if (window.localStorage.getItem(backup) === null) window.localStorage.setItem(backup, raw);
  } catch {
    guarded.add(key);
    return;
  }
  if (!broken.includes(backup)) broken.push(backup);
}

/** 試験用：覚えている控え・守っている保存先を忘れる。 */
export function __resetStoreForTest(): void {
  lastLocalRun = null;
  broken.length = 0;
  guarded.clear();
}

function write(key: string, value: unknown): boolean {
  if (typeof window === "undefined") return false;
  if (guarded.has(key)) return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}

/** 会社として使える形か（社員・部署の1人ずつまで見る。形の違う要素が混ざっていたら使わない）。 */
export function isOffice(x: unknown): x is Office {
  if (!isRecord(x)) return false;
  const o = x as Partial<Office>;
  return typeof o.id === "string" && typeof o.name === "string" && Array.isArray(o.staff) && Array.isArray(o.departments)
    && o.staff.every((s) => isRecord(s) && typeof s.id === "string" && !!s.id && (s.provider == null || typeof s.provider === "string") && typeof s.manual === "string")
    && new Set(o.staff.map((s) => s.id)).size === o.staff.length
    && o.departments.every((d) => isRecord(d) && typeof d.id === "string" && typeof d.name === "string");
}

/**
 * 取りまとめ役をちょうど1人にそろえる（印の無い会社は名簿の先頭の人、2人以上なら先の人だけ）。
 * engine・runner・画面がそれぞれ `lead` の印で役目を決めるので、読み込むときにそろえておく
 */
export function withOneLead(o: Office): Office {
  o = numberAgents(o);
  if (o.staff.length === 0) return o;
  const first = o.staff.findIndex((s) => s.lead);
  const keep = first < 0 ? 0 : first;
  if (o.staff.every((s, i) => (i === keep) === (s.lead === true))) return o;
  return { ...o, staff: o.staff.map((s, i) => ({ ...s, lead: i === keep })) };
}

export function legacyConversations(): Office[] {
  const list = read<unknown>(OFFICES_KEY);
  if (list === null) return [];
  if (!Array.isArray(list)) {
    // 読めるが会社の一覧の形ではない：これも元の文字を残す
    keepBroken(OFFICES_KEY, JSON.stringify(list));
    return [];
  }
  const good = list.filter(isOffice);
  // 形の違う会社が混ざっていたら、元の記録を残しておく（このあとの保存で、その会社は一覧から消えるため）
  if (good.length !== list.length) {
    try {
      keepBroken(OFFICES_KEY, JSON.stringify(list));
    } catch {
      /* 続ける */
    }
  }
  return good.map(withOneLead);
}

type StoredProject = Project & { unregistered?: true };

function validProjects(saved: unknown): saved is StoredProject[] {
  return Array.isArray(saved) && saved.every((p) => {
    if (!isRecord(p) || !Array.isArray(p.conversations) || !p.conversations.every(isOffice)) return false;
    if (!Object.hasOwn(p, "unregistered")) return true;
    // 解除した記録の場所は、復元時に表示したフォルダと全会話の実際の場所が一致する場合だけ使う。
    if (p.unregistered !== true || !p.workspace || typeof p.workspace !== "string") return false;
    const groups = groupProjects(p.conversations);
    return groups.length === 1 && groups[0].id === p.id && groups[0].workspace === p.workspace;
  });
}

export function allProjectsClosed(raw: string) {
  try {
    const list: unknown = JSON.parse(raw);
    return validProjects(list) && list.every((p) => p.unregistered);
  } catch { return false; }
}

// 解除した会話も同じ一覧に残す。使用量の集計や作業フォルダの保護対象からは外さない。
export function closedProjects(): Project[] | null {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    if (raw === null) return [];
    const list: unknown = JSON.parse(raw);
    return validProjects(list) ? list.filter((p) => p.unregistered) : null;
  } catch { return null; }
}

/** 旧一覧には書かない（本人が会話を消したときの clearRecords だけ）。新しい一覧が空でも、削除済みの会話を復活させない。 */
export function loadOffices(): Office[] {
  const saved = read<unknown>(PROJECTS_KEY);
  if (saved === null && !guarded.has(PROJECTS_KEY) && !broken.includes(PROJECTS_KEY + ".broken")) {
    return legacyConversations().map((item) => ({ ...item, legacy: true }));
  }
  if (validProjects(saved)) {
    return saved.flatMap((p) => p.unregistered ? [] : p.conversations).map(withOneLead);
  }
  // 記録が壊れているときに、自動保存で空の一覧を確定させない。
  if (saved !== null) keepBroken(PROJECTS_KEY, JSON.stringify(saved));
  guarded.add(PROJECTS_KEY);
  return [];
}

const digest = (text: string) => bytesToHex(sha256(utf8ToBytes(text))).slice(0, 24);

function readImported(): Record<string, string> | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(IMPORTED_KEY) ?? "null");
    return isRecord(saved) && Object.values(saved).every((v) => typeof v === "string") ? saved as Record<string, string> : null;
  } catch {
    return null;
  }
}

const logOf = (run: unknown) => (isRecord(run) && Array.isArray(run.log) ? run.log.filter(isRecord) : []);

/**
 * 旧「いま」と、仕事がどこまで進んだかの印（やり取りが無ければ空）。読めない記録は null。
 * 前の版は開いただけでも記録を書き直し、「開き直しました」等の知らせを足し、長い記録は先頭から削る。
 * それを「進んだ」と読まないよう、本人と AI の新しいやり取り・相談・成果物だけを見る
 */
function olderRun(id: string) {
  try {
    const raw = localStorage.getItem(RUN_PREFIX + id);
    if (raw === null) return null;
    const run: unknown = JSON.parse(raw);
    if (!isRecord(run) || run.officeId !== id || !isRecord(run.staff)) return null;
    const rows = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []);
    const log = logOf(run).filter((m) => m.kind !== "system");
    const work = [log.slice(-20).map((m) => [m.id, m.text]), rows(run.inbox).slice(0, 20).map((q) => [q.id, q.text, q.reply]),
      rows(run.deliveries).map((d) => d.id)];
    return { run, log, mark: work.some((w) => w.length) ? digest(JSON.stringify(work)) : "" };
  } catch {
    return null;
  }
}

/** 控えが無い保存で、旧側だけにある新しいやり取りがあるか。新しい側で消した・巻き戻した分は数えない。 */
function aheadOf(older: Record<string, unknown>[], raw: string): boolean {
  try {
    const run: unknown = JSON.parse(raw);
    const now = logOf(run);
    const ids = new Set([...now, ...logOf(isRecord(run) && isRecord(run.rewind) ? run.rewind.before : null)].map((m) => m.id));
    const at = (list: typeof now) => list.map((m) => Number(m.at)).filter(Number.isFinite);
    const common = at(older.filter((m) => ids.has(m.id)));
    const since = common.length ? Math.max(...common) : Math.min(...at(now), Infinity);
    return older.some((m) => !ids.has(m.id) && (!now.length || Number(m.at) > since));
  } catch {
    return false;
  }
}

/**
 * 前の版に戻して作った会社・進めた会話を足す。起動時、loadOffices の前に呼ぶ。旧記録は読むだけ。
 * - 新しい一覧（登録を外した分も含む）にも控えにも無い旧会社は、そのまま足す
 * - 旧「いま」が控えから進んでいれば、新しい側を上書きせず別の会話として足す。新しい側でまだ保存していない会話は旧記録をそのまま読むので足さない
 * - 控えにあって一覧に無い会話は本人が消した物。そのあと前の版で進めたときだけ、進めた分を足す
 * - 控えが無い（開発版で作った）保存では、消したのか前の版で作ったのか分からない。失わないほうを選んで一度だけ足す
 * 番号は中身から決めるので、途中で保存に失敗しても、窓が2つでも、同じ会話は増えない
 */
export function importOlderConversations(title: (name: string) => string): boolean {
  if (typeof window === "undefined" || removingWorktree()) return false;
  const current = loadOffices();
  const closed = closedProjects();
  if (!closed || guarded.has(PROJECTS_KEY)) return false;
  const seen = readImported();
  const next: Record<string, string> = { ...seen };
  const ids = new Set([...current, ...closed.flatMap((p) => p.conversations)].map((o) => o.id));
  const names = new Set(current.map((o) => o.name));
  const added: Office[] = [];
  const written: string[] = [];
  try {
    for (const o of legacyConversations()) {
      const known = seen?.[o.id];
      const older = olderRun(o.id);
      const mark = older?.mark ?? "";
      if (!ids.has(o.id) && known === undefined) {
        added.push({ ...o, legacy: true });
        ids.add(o.id);
        next[o.id] = mark;
        continue;
      }
      if (known === undefined) next[o.id] = mark;
      if (!older || !mark || known === mark) continue;
      const raw = localStorage.getItem(PROJECT_RUN + o.id);
      const shown = current.find((c) => c.id === o.id);
      const readsOlder = raw === null && (known === undefined ||
        (shown?.legacy === true && o.staff.every((s) => shown.staff.some((m) => m.id === s.id))));
      if (readsOlder || (known === undefined && !aheadOf(older.log, raw!))) {
        next[o.id] = mark;
        continue;
      }
      const id = digest(o.id + "\n" + mark);
      if (!ids.has(id)) {
        const key = PROJECT_RUN + id;
        if (localStorage.getItem(key) === null) {
          try {
            localStorage.setItem(key, JSON.stringify({ ...older.run, officeId: id }));
          } catch (error) {
            // 控えを進めないので、空きができた次の起動で足せる。旧記録は「過去の会話」から読める
            console.warn("前の版で進めた会話を取り込めませんでした", error);
            if (known === undefined) delete next[o.id];
            continue;
          }
          written.push(key);
        }
        const base = title(o.name);
        let name = base;
        for (let n = 2; names.has(name); n++) name = base + " (" + n + ")";
        names.add(name);
        added.push({ ...o, id, name });
        ids.add(id);
      }
      next[o.id] = mark;
    }
    // 一覧に足せてから控える。逆にすると、足せなかった会話を「本人が消した」と読んでしまう
    if (added.length && !writeRoster([...current, ...added], closed)) {
      for (const key of written) localStorage.removeItem(key);
      return false;
    }
    if (!seen || JSON.stringify(seen) !== JSON.stringify(next)) write(IMPORTED_KEY, next);
  } catch (error) {
    console.warn("前の版の会話を確認できませんでした", error);
    return false;
  }
  return added.length > 0;
}

export function saveOffices(offices: Office[]): boolean {
  const closed = closedProjects();
  return closed !== null && writeRoster(offices, closed);
}

function writeRoster(offices: Office[], closed: Project[]) {
  if (removingWorktree() || guarded.has(OFFICES_KEY) || guarded.has(PROJECTS_KEY)) return false;
  const archived = closed.flatMap((p) => p.conversations);
  const ids = new Set(archived.map((o) => o.id));
  const imports = new Set(archived.map((o) => o.importedKey).filter(Boolean));
  if (ids.size !== archived.length || offices.some((o) => ids.has(o.id) ||
      (o.importedKey && imports.has(o.importedKey)))) return false;
  const saved = write(PROJECTS_KEY, [...groupProjects(offices), ...closed.map((p) => ({ ...p, unregistered: true }))]);
  if (saved) window.dispatchEvent(new Event("unicrew:roster"));
  return saved;
}

// 登録状態だけを1回の書き込みで変える。会話本文、下書き、ファイルには触らない。
export function changeRegistration(visible: Office[], project: Project, restore: boolean): Office[] | null {
  const before = loadOffices();
  const closed = closedProjects();
  if (!closed || JSON.stringify(before) !== JSON.stringify(visible) ||
      new Set(before.map((o) => o.id)).size !== before.length) return null;
  const groups = restore ? closed : groupProjects(before);
  const found = groups.find((g) => JSON.stringify(g) === JSON.stringify(project));
  if (!found?.workspace) return null;
  const members = new Set(found.conversations.map((o) => o.id));
  const next = restore ? [...before, ...found.conversations.map(withOneLead)] : before.filter((o) => !members.has(o.id));
  if (new Set(next.map((o) => o.id)).size !== next.length) return null;
  const rest = restore ? closed.filter((g) => g !== found) : [...closed, found];
  return writeRoster(next, rest) ? next : null;
}

export function loadActiveOfficeId(): string | null {
  const v = read<string>(ACTIVE_KEY) ?? read<string>("unicrew.offices.active.v1");
  return typeof v === "string" ? v : null;
}

export function saveActiveOfficeId(id: string | null): void {
  if (id === null) {
    try {
      window.localStorage.removeItem(ACTIVE_KEY);
    } catch {
      /* 保存できなくても続ける */
    }
    return;
  }
  write(ACTIVE_KEY, id);
}

/** 回数として読めるものだけ使う（無い・変な値は 0）。 */
function count(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/** 返事に付いた作業の記録を読み戻す（形が合わなければ null） */
function workOf(v: unknown): TurnWork | null {
  if (!isRecord(v) || typeof v.ms !== "number" || !Number.isFinite(v.ms) || v.ms < 0 || !Array.isArray(v.tools)) return null;
  const tools = v.tools
    .filter((x): x is TurnWork["tools"][number] => isRecord(x) && typeof x.text === "string" && typeof x.error === "boolean")
    .slice(0, MAX_WORK_TOOLS)
    .map((x) => ({ text: x.text.slice(0, 300), error: x.error }));
  const total = Number.isSafeInteger(v.total) ? Math.max(tools.length, Number(v.total)) : tools.length;
  const known = tools.filter((x) => x.error).length;
  const failures = Number.isSafeInteger(v.failures) ? Math.min(known + total - tools.length, Math.max(known, Number(v.failures))) : known;
  return tools.length > 0 ? { ms: v.ms, tools, total, failures, details: readWorkDetails(v.details) } : null;
}

/** 社員ごとの会話を読み戻す（形の合う行だけ・上限の行数まで） */
function threadsOf(v: unknown, office: Office): NonNullable<OfficeRun["threads"]> {
  const out: NonNullable<OfficeRun["threads"]> = {};
  if (!isRecord(v)) return out;
  const ids = new Set(office.staff.map((s) => s.id));
  for (const [sid, lines] of Object.entries(v)) {
    // 名簿にいない人（消した社員）の会話は読み戻さない
    if (!ids.has(sid) || !Array.isArray(lines)) continue;
    const ok = lines.filter(
      (x): x is NonNullable<OfficeRun["threads"]>[string][number] =>
        isRecord(x) && typeof x.id === "string" && typeof x.text === "string" && typeof x.at === "number" &&
        (x.role === "in" || x.role === "direct" || x.role === "out" || x.role === "tool" || x.role === "system"),
    );
    if (ok.length > 0) {
      const member = office.staff.find((m) => m.id === sid)!;
      const lead = office.staff.find((m) => m.lead);
      // 氏名だけの旧記録は表示に使わず、内部 ID に対応する AI をここで固定する。
      out[sid] = ok.slice(-MAX_THREAD_LINES).map((line) => ({
        ...line, agent: line.agent ?? agentStamp(office, member),
        details: line.role === "tool" ? readWorkDetails(line.details) : undefined,
        ...(line.role === "in" && lead ? { sender: line.sender ?? agentStamp(office, lead) } : {}),
      }));
    }
  }
  return out;
}

/** 自動で通した操作の記録を読み戻す（形の合う物だけ・id が重なったら先の物だけ・上限の件数まで）。 */
function autoLogOf(v: unknown, office: Office): NonNullable<OfficeRun["autoLog"]> {
  const out: NonNullable<OfficeRun["autoLog"]> = [];
  if (!Array.isArray(v)) return out;
  const seen = new Set<string>();
  for (const x of v) {
    if (out.length >= MAX_AUTO_LOG) break;
    if (!isRecord(x) || typeof x.id !== "string" || x.id === "" || seen.has(x.id)) continue;
    if (typeof x.text !== "string" || typeof x.staffId !== "string" || typeof x.at !== "number" || !Number.isFinite(x.at)) continue;
    seen.add(x.id);
    const member = office.staff.find((s) => s.id === x.staffId);
    const agent = isRecord(x.agent) ? x.agent as import("./agents").AgentStamp : member && agentStamp(office, member);
    // 鍵らしい文字ごと残っていた記録は、本文を空にして読む（画面は「入力の内容を伏せた作業」と出す）
    out.push({ id: x.id, staffId: x.staffId, at: x.at, agent, text: maskStoredAutoText(x.text).slice(0, ASK_DETAIL_MAX + 400) });
  }
  return out;
}

function readRewind(value: unknown, office: Office): RewindCopy | undefined {
  if (!isRecord(value) || !isRecord(value.before) || !Array.isArray(value.before.log) ||
      typeof value.at !== "number" || !Number.isFinite(value.at)) return;
  const files = value.files;
  if (files !== "checked" && files !== "unchanged" && files !== "pending" && files !== "restored" && files !== "unknown") return;
  // 控えを読み込むときも通常の履歴と同じ検査を通し、接続番号や入れ子の控えは読み込まない。
  const prior = repairRun({ ...value.before, officeId: office.id, staff: {}, rewind: undefined }, office);
  if (!prior) return;
  return { at: value.at, files, before: transcript(prior), ...(isOid(value.safety) ? { safety: value.safety } : {}) };
}

/** 保存されていた「いま」を、欠けている所を既定の値で埋めて使える形にする。直せない形なら null。 */
export function repairRun(saved: unknown, office: Office): OfficeRun | null {
  if (!isRecord(saved) || saved.officeId !== office.id || !isRecord(saved.staff)) return null;
  const base = emptyRun(office);
  const s = saved as Partial<OfficeRun> & Record<string, unknown>;
  const deviceMove = restoreDeviceMove(s.deviceMove);
  if (s.deviceMove !== undefined && !deviceMove) return null;
  const staff: OfficeRun["staff"] = {};
  for (const [id, rt] of Object.entries(s.staff as Record<string, unknown>)) {
    if (!isRecord(rt)) continue;
    const merged = { ...base.staff[id] ?? emptyStaffRuntime(), ...(rt as object) } as OfficeRun["staff"][string];
    delete merged.providerTasks;
    delete merged.steerTurn;
    delete merged.carried;
    delete merged.begun;
    if (merged.claudeBaseline !== undefined) merged.claudeBaseline = readClaudeBaseline(merged.claudeBaseline);
    if (!["idle", "working", "waiting", "done"].includes(merged.status)) merged.status = "idle";
    if (!isRecord(merged.tools)) merged.tools = {};
    if (!Number.isSafeInteger(merged.unsplitTokens) || (merged.unsplitTokens ?? 0) <= 0) delete merged.unsplitTokens;
    if (typeof merged.draft !== "string") merged.draft = "";
    const job = cleanJobName(merged.job);
    if (job) merged.job = job; else delete merged.job;
    const pos = merged.placement;
    if (!pos || !["normal", "archived", "pinned", "later"].includes(pos.mode) ||
      (pos.until !== undefined && (!Number.isSafeInteger(pos.until) || pos.until < 0))) delete merged.placement;
    staff[id] = merged;
  }
  const arr = <T,>(v: unknown, fallback: T[]): T[] => (Array.isArray(v) ? (v.filter((x) => isRecord(x)) as T[]) : fallback);
  const usage = isRecord(s.usage) ? { ...base.usage, ...(s.usage as object) } : base.usage;
  if (!Number.isSafeInteger(usage.unsplitTokens) || (usage.unsplitTokens ?? 0) <= 0) delete usage.unsplitTokens;
  for (const k of ["leadTurns", "staffTurns", "inputTokens", "outputTokens", "activeMs"] as const) if (typeof usage[k] !== "number" || !Number.isFinite(usage[k])) usage[k] = 0;
  if (!validBudget(usage.tokenBudget) && usage.tokenBudget !== 0) delete usage.tokenBudget;
  if (!usage.tokenBudget || usage.budgetStopped !== true) delete usage.budgetStopped;
  if (usage.forGoal!==true) delete usage.forGoal;
  if (typeof usage.startedAt !== "number") usage.startedAt = null;
  if (typeof usage.title !== "string" || !usage.title) delete usage.title;
  if (typeof usage.titlePrivate !== "boolean") delete usage.titlePrivate;
  if (usage.titleDirect !== true) delete usage.titleDirect;
  if (typeof usage.activeSince !== "number") usage.activeSince = null;
  const held = restorePaused(office.id, arr<OfficeRun["log"][number]>(s.log, base.log)
    .filter(m => typeof m.text === "string"), s.pausedRequests);
  return {
    ...base,
    importedChat: restoreImportedChat(s.importedChat),
    ...(deviceMove ? { deviceMove } : {}),
    interruption: readInterruption(s.interruption),
    continuation: readContinuation(s.continuation),
    localGoal: readGoal(s.localGoal),
    staff: { ...base.staff, ...staff },
    log: held.log
      .map((m) => {
        // 作業の記録は形が合うときだけ残す（壊れていたら返事だけ見せる）
        const speaker = office.staff.find((p) => p.id === m.staffId);
        if (!m.agent && speaker) m = { ...m, agent: agentStamp(office, speaker) };
        if (m.steering === "sending") m = { ...m, steering: "unknown" };
        if (m.work === undefined) return m;
        const w = workOf(m.work);
        if (w) return { ...m, work: w };
        const rest = { ...m };
        delete rest.work;
        return rest;
      }),
    approval: isRecord(s.approval) && typeof s.approval.title === "string" && typeof s.approval.staffId === "string" ? (s.approval as unknown as OfficeRun["approval"]) : null,
    permissions: arr(s.permissions, base.permissions),
    deliveries: arr(s.deliveries, base.deliveries).filter((d) => isRecord((d as { artifact?: unknown }).artifact)).map((d) => {
      const author = office.staff.find((m) => m.id === d.staffId);
      return author && !d.agent ? { ...d, agent: agentStamp(office, author) } : d;
    }),
    // 「自動で許可しました」の知らせに鍵らしい文字ごと残っていた分は、本文を伏せて読む（ほかの知らせは変えない）
    notices: arr(s.notices, base.notices).filter((notice) => typeof notice.text === "string")
      .map((notice) => noticeView(office, maskStoredNotice(notice))),
    inbox: arr(s.inbox, base.inbox),
    cheerAt: typeof s.cheerAt === "number" ? s.cheerAt : 0,
    usage,
    routineResults: readResults(s.routineResults),
    rewind: readRewind(s.rewind, office),
    history: readHistory(s.history),
    limits: readLimits(s.limits),
    limitWait: readLimitWait(s.limitWait),
    awaiting: Array.isArray(s.awaiting) ? s.awaiting.filter((x): x is string => typeof x === "string") : [],
    reports: arr(s.reports, base.reports).map((r) => {
      // 渡すときに files を並びとして読むので、形の違う値は空にする（読み込みで落とさない）
      let out = Array.isArray(r.files) && r.files.every((f) => typeof f === "string") ? r : { ...r, files: Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === "string") : [] };
      if (out.job !== undefined && typeof out.job !== "string") { const { job: _job, ...rest } = out; out = rest; }
      if (out.id !== undefined && typeof out.id !== "string") { const { id: _id, ...rest } = out; out = rest; }
      if (out.uncertain !== undefined && out.uncertain !== true) { const { uncertain: _u, ...rest } = out; out = rest; }
      return out;
    }),
    ...readJobs(s),
    pausedRequests: held.pausedRequests,
    waitingFiles: readWaitingFiles(s.waitingFiles),
    pendingTarget: typeof s.pendingTarget === "string" && /^[a-f0-9]{64}$/.test(s.pendingTarget) ? s.pendingTarget : undefined,
    pending: Array.isArray(s.pending) ? s.pending.filter((x): x is string => typeof x === "string")
      .map((line) => line.replace(/^【社長から】\n/, BOSS_PREFIX)) : [],
    busy: s.busy === true,
    briefed: s.briefed === true,
    // 自動で進めた回数と、自動で通した許可の記録（開き直しても上限と記録を引き継ぐ）
    autoAnswers: count(s.autoAnswers),
    autoApprovals: count(s.autoApprovals),
    reviewRoster: typeof s.reviewRoster === "string" ? s.reviewRoster :
      (s.approval || Array.isArray(s.log) && s.log.some((m) => m?.kind === "question" && !m.answered)) ? rosterKey(office) : undefined,
    autoLog: autoLogOf(s.autoLog, office),
    threads: threadsOf(s.threads, office),
    ...(Array.isArray(s.screens) ? { screens: arr<{ id: string }>(s.screens, []).filter((x) => typeof x.id === "string").slice(-100) } : {}),
  };
}

// この窓で最後に読み書きした会話だけを覚える。別窓で進んだ記録に定期の指示を重ねない。
let lastLocalRun: { id: string; raw: string | null; clean?: OfficeRun; recovered?: OfficeRun } | null = null;

function rememberRun(id: string) {
  try {
    lastLocalRun = { id, raw: localStorage.getItem(PROJECT_RUN + id) };
  } catch {
    lastLocalRun = null;
  }
}

export function isRunCurrent(id: string): boolean {
  try {
    return lastLocalRun?.id === id && lastLocalRun.raw === localStorage.getItem(PROJECT_RUN + id);
  } catch {
    return false;
  }
}

/**
 * 設定で明細を開いた時点の、保存済みの数字だけを返す。
 * loadRun は再開処理や別窓との照合にも使うので、集計では呼び出さない。
 */
export function readDeviceUsage() {
  const rows: ReturnType<typeof readHistory> = [];
  let incomplete = false;
  const seen = new Set<string>();
  const collect = (item: unknown, legacy: boolean) => {
    if (!isOffice(item) || !item.id || seen.has(item.id)) {
      incomplete = true;
      return;
    }
    seen.add(item.id);
    try {
      // 正式な保存がある場合、古い会社の記録や巻き戻しの控えを重ねて数えない。
      const current = localStorage.getItem(PROJECT_RUN + item.id);
      const raw = current ?? (legacy || item.legacy === true ? localStorage.getItem(RUN_PREFIX + item.id) : null);
      if (raw === null) return;
      const record: unknown = JSON.parse(raw);
      if (!isRecord(record) || record.officeId !== item.id || !isRecord(record.staff)) {
        incomplete = true;
        return;
      }
      if (record.history === undefined) return;
      if (!Array.isArray(record.history)) {
        incomplete = true;
        return;
      }
      const valid = record.history.filter((r) => isRecord(r) &&
        Number.isSafeInteger(r.input) && Number(r.input) >= 0 &&
        Number.isSafeInteger(r.output) && Number(r.output) >= 0);
      const saved = readHistory(valid);
      if (saved.length !== record.history.length) incomplete = true;
      rows.push(...saved);
    } catch {
      // ほかの会話の集計は続け、合計に含められなかったことを画面に出す。
      incomplete = true;
    }
  };
  try {
    const projects = localStorage.getItem(PROJECTS_KEY);
    if (projects === null) {
      const legacy: unknown = JSON.parse(localStorage.getItem(OFFICES_KEY) ?? "[]");
      if (!Array.isArray(legacy)) return null;
      for (const item of legacy) collect(item, true);
    } else {
      const groups: unknown = JSON.parse(projects);
      if (!Array.isArray(groups)) return null;
      for (const group of groups) {
        if (!isRecord(group) || !Array.isArray(group.conversations)) {
          incomplete = true;
          continue;
        }
        for (const item of group.conversations) collect(item, false);
      }
    }
    const short = readShortUsage();
    if (short) rows.push(...short);
    else incomplete = true;
    return { rows, incomplete, at: Date.now() };
  } catch {
    return null;
  }
}

// 保存時点の状態で確かめる。実行中の仕事を再起動時の「停止済み」に変換しない。
export function canRunProjectAction(office: Office) {
  const key = PROJECT_RUN + office.id;
  if (!isRunCurrent(office.id) || lastLocalRun?.recovered || guarded.has(key) || broken.includes(key + ".broken")) return false;
  try {
    const raw = lastLocalRun?.raw;
    const run = raw ? repairRun(JSON.parse(raw), office) : lastLocalRun?.clean ??
      (office.legacy && localStorage.getItem(RUN_PREFIX + office.id) ? null : emptyRun(office));
    const state = run?.routineResults?.[0]?.state;
    return !!run && canSeparate(run) && !run.reports.length && state !== "waiting" && state !== "running";
  } catch {
    return false;
  }
}

function interrupted(before: OfficeRun, after: OfficeRun) {
  const state = before.routineResults?.[0]?.state;
  return before.busy || before.permissions.length || before.pending?.length || state === "waiting" ||
    after.routineResults?.[0]?.state !== state;
}

/** 選択中の保存基準を切り替えず、終了時に裏で動いていた会話も復旧する。 */
export async function recoverClosedRuns(list: Office[], selected: string | undefined, locale: Locale, signal: AbortSignal) {
  if (!navigator.locks) return;
  const projects = localStorage.getItem(PROJECTS_KEY);
  for (const office of list) {
    if (signal.aborted) return;
    if (office.id === selected) continue;
    const key = PROJECT_RUN + office.id;
    const raw = localStorage.getItem(key);
    if (!raw || guarded.has(key) || broken.includes(key + ".broken")) continue;
    try {
      await ifConversationClosed(office.id, () => {
        if (signal.aborted || lastLocalRun?.id === office.id || localStorage.getItem(PROJECTS_KEY) !== projects) return;
        const record = backgroundRecord(office, raw);
        if (!record.current()) return;
        const saved = JSON.parse(raw);
        if (!saved?.busy && !saved?.permissions?.length && !saved?.pending?.length && !saved?.routineResults?.length) return;
        const before = repairRun(saved, office);
        if (!before) return;
        const after = reconcileRun(before, office, { afterRestart: true, locale, keep: usageRetention() });
        if (interrupted(before, after) && !record.save(after)) console.warn("中断した会話の復旧を保存できませんでした");
      });
    } catch {
      // 破損した記録はその会話を開くときの退避処理に任せる。本文はログに出さない。
      console.warn("開いていない会話の状態を確認できませんでした");
    }
  }
}

/** 開き直したときに読む。動いていた仕事は「止まっている」状態に直して返す。 */
export function loadRun(office: Office, locale: Locale = "ja"): OfficeRun {
  rememberRun(office.id);
  const current = PROJECT_RUN + office.id;
  let key = current;
  let saved = read<unknown>(current);
  if (saved === null && !guarded.has(current) && !broken.includes(current + ".broken") &&
      (office.legacy || read<unknown>(PROJECTS_KEY) === null)) {
    key = RUN_PREFIX + office.id;
    saved = read<unknown>(key);
  }
  if (saved === null) return emptyRun(office);
  try {
    const repaired = repairRun(saved, office);
    if (repaired) {
      const restored = reconcileRun(repaired, office, { afterRestart: true, locale, keep: usageRetention() });
      if (lastLocalRun && key === current) {
        lastLocalRun.clean = restored;
        if (interrupted(repaired, restored)) lastLocalRun.recovered = restored;
      }
      return restored;
    }
  } catch {
    /* 下で控えを残して、空から始める */
  }
  try {
    keepBroken(key, JSON.stringify(saved));
  } catch {
    /* 続ける */
  }
  return emptyRun(office);
}

/** 読んだだけの窓は復元した表示で別の窓の仕事を上書きしない。 */
export const isCleanRun = (run: OfficeRun) => lastLocalRun?.clean === run;
export const needsRecoverySave = (run: OfficeRun) => lastLocalRun?.recovered === run;

export function saveRun(run: OfficeRun, recovery = false): boolean {
  if (isCleanRun(run) && !recovery) return true;
  if (lastLocalRun?.recovered && (!recovery || !needsRecoverySave(run))) return false;
  if (!isRunCurrent(run.officeId)) return false;
  try {
    const raw = serializeRun(run);
    const key = PROJECT_RUN + run.officeId;
    if (guarded.has(key) || !isRunCurrent(run.officeId)) return false;
    localStorage.setItem(key, raw);
    lastLocalRun = { id: run.officeId, raw, clean: run };
    void moveOlder(run.officeId, run.log);
    if (run.routineResults?.length) window.dispatchEvent(new CustomEvent(RUN_SAVED, { detail: run.officeId }));
    return true;
  } catch {
    return false;
  }
}

function serializeRun(run: OfficeRun) {
  // 書きかけの返事と道具の中身は保存しない。
  const staff: OfficeRun["staff"] = {};
  // 吹き出し（いま使っている道具の短い説明）も保存しない。開き直すと空にする表示で、引数の値が入ることがある。
  for (const [id, s] of Object.entries(run.staff)) staff[id] = { ...s, draft: "", carried: undefined, begun: undefined, tools: {}, providerTasks: undefined, steerTurn: undefined, bubble: null };
  // 送っていない依頼の知らせはその場かぎり（依頼の抜粋を保存に残さない・再起動で聞き直さない）
  const permissions = run.permissions.map(p => {
    if (p.questions) return { ...p, questions: undefined };
    // 道具の引数は本人が今開いている許可の札だけに出し、保存しない（開き直すと札は消える。再起動で許可を復活させない）。
    // ACP では道具の名前に引数が入ることがあるので、名前も鍵らしければ残さない。
    return { ...p, toolName: maskStoredToolName(p.toolName), text: "", complete: undefined, private: undefined };
  });
  return JSON.stringify({ ...run, log:markPaused(run), staff, permissions, unsentNote: undefined, unsentAsked: undefined, inquiries: undefined });
}

/** 新しい会話の履歴を先に保存する。元の会話の保存先や照合先は切り替えない。 */
export function saveFork(source: string, saved: Office[], next: Office, state: OfficeRun) {
  const key = PROJECT_RUN + next.id;
  if (state.officeId !== next.id || guarded.has(key) || !isRunCurrent(source) ||
      !saved.some((o) => o.id === source) || saved.some((o) => o.id === next.id)) return false;
  try {
    const raw = serializeRun(state);
    if (localStorage.getItem(key) !== null || localStorage.getItem(key + ".broken") !== null) return false;
    localStorage.setItem(key, raw);
    if (isRunCurrent(source) && JSON.stringify(loadOffices()) === JSON.stringify(saved) &&
        saveOffices([...saved, next])) return true;
    // 追加前の一覧が変わった、または容量が足りない。今回だけの控えを取り消す。
    if (localStorage.getItem(key) === raw && !loadOffices().some((o) => o.id === next.id)) localStorage.removeItem(key);
  } catch (error) {
    console.warn("分けた会話を保存できませんでした", error);
  }
  return false;
}

/** 表示中の会話の照合先は切り替えずに、裏で動く一つの仕事の記録を管理する。 */
export function openRoutineRun(office: Office, locale: Locale) {
  const key = PROJECT_RUN + office.id;
  if (!office.worktree || office.legacy || guarded.has(key) || broken.includes(key + ".broken")) return null;
  try {
    const raw = localStorage.getItem(key);
    const prior = raw === null ? emptyRun(office) : repairRun(JSON.parse(raw), office);
    const state = prior?.routineResults?.[0]?.state;
    if (!prior || !canSeparate(prior) || prior.reports.length || state === "running" || state === "waiting") return null;
    return {
      run: reconcileRun(prior, office, { afterRestart: true, locale, keep: usageRetention() }),
      ...backgroundRecord(office, raw),
    };
  } catch (error) {
    console.warn("定期の仕事の会話を読み込めませんでした", error);
    return null;
  }
}

/** 依頼を確認した時点と同じ会話を、今見ている会話の保存基準を変えずに開く。 */
export function openReviewedRun(office: Office, expected: string | null, locale: Locale, question?: string) {
  const key = PROJECT_RUN + office.id;
  if (office.legacy || guarded.has(key) || broken.includes(key + ".broken") ||
      savedConversation(office) !== expected) return null;
  try {
    const prior = expected === null ? emptyRun(office) : repairRun(JSON.parse(expected), office);
    const state = prior?.routineResults?.[0]?.state;
    const ready = (value: OfficeRun) => question ? ordinaryQuestion(office,value)?.id === question : canSeparate(value);
    if (!prior || !ready(prior) || prior.reports.length || prior.interruption ||
        (prior.limitWait && !prior.limitWait.claimedAt) || state === "running" || state === "waiting") return null;
    const run = reconcileRun(prior, office, { afterRestart: true, locale, keep: usageRetention() });
    if (!ready(run)) return null;
    return {
      run, ...backgroundRecord(office, expected, true),
      // 枝の返事を戻すときは、読み込み時に整えた他の値を元の保存内容へ書き戻さない。
      appendReturn(entry: import("./types").BossMessage) {
        if (question || !entry.mergedReply || entry.kind !== "system" || !entry.handoffDraft ||
            guarded.has(key) || broken.includes(key + ".broken")) return false;
        try {
          const record = expected === null ? JSON.parse(serializeRun(run)) : JSON.parse(expected);
          if (record.officeId !== office.id || !Array.isArray(record.log) || record.log.length !== run.log.length ||
              record.log.some((row: unknown) => !isRecord(row) || row.id === entry.id)) return false;
          const next = JSON.stringify({ ...record, log: [...record.log, entry] });
          if (localStorage.getItem(key) !== expected) return false;
          localStorage.setItem(key, next);
          window.dispatchEvent(new CustomEvent(RUN_SAVED, { detail: office.id }));
          return true;
        } catch (error) {
          console.warn("元の会話に引用を保存できませんでした", error);
          return false;
        }
      },
    };
  } catch (error) {
    console.warn("依頼先の会話を開けませんでした", error);
    return null;
  }
}

/**
 * 本人の端末から届いた一通を入れるために、画面に出していない会話を開く。今見ている会話の保存基準は変えない。
 * 前に途中で止まった会話・渡していない報告が残る会話・前の版の会話も、画面で開いたときと同じように整えて続ける。
 */
export function openOwnerRun(office: Office, expected: string | null, locale: Locale, ready: (run: OfficeRun) => boolean) {
  const key = PROJECT_RUN + office.id;
  if (guarded.has(key) || broken.includes(key + ".broken") || savedConversation(office) !== expected) return null;
  try {
    const prior = expected === null ? emptyRun(office) : repairRun(JSON.parse(expected), office);
    if (!prior || !ready(prior)) return null;
    const run = reconcileRun(prior, office, { afterRestart: true, locale, keep: usageRetention() });
    // 前の版の会話の記録は別の場所にある。書くのは新しい場所だけなので、そこに誰も書いていないことを照合する
    return ready(run) ? { run, ...backgroundRecord(office, localStorage.getItem(key), true) } : null;
  } catch (error) {
    console.warn("端末から送る先の会話を開けませんでした", error instanceof Error ? error.name : "open");
    return null;
  }
}

/** 画面を離れる直前に保存した時点から、その会話の変更だけを照合する。 */
export function detachRun(office: Office, run: OfficeRun) {
  if (run.officeId !== office.id || !lastLocalRun || !isRunCurrent(office.id) ||
      !isCleanRun(run) || needsRecoverySave(run)) return null;
  return backgroundRecord(office, lastLocalRun.raw, true);
}

function backgroundRecord(office: Office, original: string | null, manual = false) {
  const key = PROJECT_RUN + office.id;
  let raw = original;
  const current = () => {
    try { return localStorage.getItem(key) === raw && !guarded.has(key); }
    catch { return false; }
  };
  return {
    current,
    save(run: OfficeRun) {
      if (run.officeId !== office.id) return false;
      try {
        const next = serializeRun(run);
        if (!current()) return false;
        localStorage.setItem(key, next);
        raw = next;
        void moveOlder(run.officeId, run.log);
        window.dispatchEvent(new CustomEvent(RUN_SAVED, { detail: office.id }));
        return true;
      } catch (error) {
        console.warn("別の会話で進めている仕事を保存できませんでした", error);
        return false;
      }
    },
    // 予定の記録を保存できない場合は、送信前にこの窓で書いた分だけを戻す。
    rollback() {
      try {
        if (!current()) return false;
        if (original === null) localStorage.removeItem(key);
        else localStorage.setItem(key, original);
        raw = original;
        window.dispatchEvent(new CustomEvent(RUN_SAVED, { detail: office.id }));
        return true;
      } catch (error) {
        console.warn("送信前の会話に戻せませんでした", error);
        return false;
      }
    },
    take(run: OfficeRun) {
      // 容量不足でも、元の版と一致する手動の仕事は最新の応答を表示して通常の保存再試行へ渡せる。
      if (manual) {
        if (run.officeId !== office.id || !current()) return false;
        lastLocalRun = { id: office.id, raw };
        return true;
      }
      if (!this.save(run)) return false;
      lastLocalRun = { id: office.id, raw, clean: run };
      return true;
    },
  };
}

/** 履歴の表示だけでは選択中の会話や、他窓との照合に使う記録を変更しない。 */
export const RUN_SAVED = "unicrew:routine-run-saved";
export const isRunKey = (key: string | null) => key === null || key.startsWith(PROJECT_RUN);
/** 並べて読む会話の更新検知用。loadRun と違い、保存前の照合対象を変更しない。 */
export function savedConversation(office: Office) {
  try {
    return localStorage.getItem(PROJECT_RUN + office.id) ??
      (office.legacy ? localStorage.getItem(RUN_PREFIX + office.id) : null);
  } catch (error) {
    console.warn("並べて読む会話を取得できませんでした", error);
    return undefined;
  }
}

/** 予定一覧には本文を渡さず、この会話で開始した記録の時刻と状態だけを返す。 */
export function savedRoutineStates(officeId: string) {
  const raw = localStorage.getItem(PROJECT_RUN + officeId);
  if (!raw) return [];
  const data = JSON.parse(raw);
  if (data?.officeId !== officeId) throw new Error("履歴の会話番号が一致しません");
  return readResults(data.routineResults).map(({id,startedAt,state,manual}) => ({id,startedAt,state,manual}));
}

export function savedResults(officeId: string) {
  const raw = localStorage.getItem(PROJECT_RUN + officeId);
  if (!raw) return [];
  const data = JSON.parse(raw);
  if (data?.officeId !== officeId) throw new Error("履歴の会話番号が一致しません");
  const messages = new Map<string, string>();
  if (Array.isArray(data.log)) {
    for (const message of data.log) {
      if (typeof message?.id === "string" && typeof message.text === "string" &&
          ["lead", "question", "system"].includes(message.kind)) messages.set(message.id, message.text);
    }
  }
  return readResults(data.routineResults).map((row) => ({ ...row, text: row.messageId ? messages.get(row.messageId) : undefined }));
}

/** 消した会話の古い行が残っていれば片付ける。一覧を読めないときや、会話の番号がどこかに残っているときは消さない。 */
export function tidyOlder(pause?: () => Promise<void>): Promise<void> {
  return pruneOlder((id) => {
    const list = localStorage.getItem(PROJECTS_KEY);
    return !list || !validProjects(JSON.parse(list)) || list.includes(JSON.stringify(id)) ||
      [PROJECT_RUN + id, PROJECT_RUN + id + ".broken", RUN_PREFIX + id].some((key) => localStorage.getItem(key) !== null);
  }, pause);
}

/** 会話の記録と、その会話だけが使う道具の画面・スマホから届いた資料を消す。clearRecords で先に外したときは、外す前の記録 before を渡す。 */
export function deleteRun(officeId: string, before?: string | null): void {
  void dropPapers(officeId);
  void removeOlder(officeId).catch(() => console.warn("移した古いやり取りを消せませんでした。次に開いたときにもう一度消します"));
  try {
    const saved = before ?? window.localStorage.getItem(PROJECT_RUN + officeId);
    window.localStorage.removeItem(PROJECT_RUN + officeId);
    const screens = screensIn(saved);
    if (!screens.length) return;
    // 分けた会話は同じ画面を指すので、ほかの会話が使っている物は残す。
    const used = new Set(Object.keys(window.localStorage).filter((key) => key.startsWith(PROJECT_RUN))
      .flatMap((key) => screensIn(window.localStorage.getItem(key))));
    void forgetScreens(screens.filter((id) => !used.has(id)));
  } catch {
    /* 消せなくても続ける */
  }
}

/**
 * 本人が消す会話の記録と、前の版の記録・一覧の行を消す。残すと保存場所が空かず、前の版に戻したときに中身の無い会話が出る。
 * 一覧を保存する前に閉じられたら、その会話は中身の無い会話として開く（もう一度消せる）。
 * ほかの会話の行は、読めない物も含めてそのまま残す。新しい一覧を保存できなかったときに元へ戻す関数を返す。
 */
export function clearRecords(officeId: string): () => void {
  const kept: [string, string][] = [];
  const keep = (key: string) => {
    const raw = localStorage.getItem(key);
    if (raw !== null) kept.push([key, raw]);
    return raw;
  };
  try {
    const head = chatPreferenceHead(officeId);
    const rules = Object.keys(localStorage).filter(key => key.startsWith(head));
    for (const key of [PROJECT_RUN + officeId, RUN_PREFIX + officeId, ...rules]) {
      keep(key);
      localStorage.removeItem(key);
    }
    const list: unknown = JSON.parse(keep(OFFICES_KEY) ?? "null");
    const rest = Array.isArray(list) ? list.filter((o) => !isRecord(o) || o.id !== officeId) : [];
    if (Array.isArray(list) && rest.length !== list.length) localStorage.setItem(OFFICES_KEY, JSON.stringify(rest));
  } catch (error) {
    console.warn("前の版の一覧から会話を外せませんでした", error);
  }
  return () => { for (const [key, raw] of kept) localStorage.setItem(key, raw); };
}

/** 会話の保存に出てくる、道具の画面の番号（追補636）。巻き戻しの控えや、壊れて読めない会話からも拾えるよう文字のまま探す。 */
function screensIn(saved: string | null): string[] {
  return [...new Set([...(saved ?? "").matchAll(/"id":"([0-9a-f]{32})"/g)].map((m) => m[1]))];
}

/** 過去の会話は再開処理を通さず、当時の担当・作業状況をそのまま参照する。 */
export function legacyHistory(office: Office) {
  const saved = read<unknown>(RUN_PREFIX + office.id);
  if (saved === null) return null;
  try {
    return repairRun(saved, office);
  } catch (error) {
    console.warn("移行前の会話を読み取れませんでした", error);
    return null;
  }
}

/**
 * 前の版の「AIオフィスの記録」（一覧 unicrew.offices.v1 と「いま」unicrew.office.run.v1.<番号>）のうち、
 * いまの会話へ全部写って、もうどこからも読まれない分だけを消す（0.10.2・記録の画面を外したのに合わせて）。起動時に importOlderConversations の後で呼ぶ。
 * 消すのは次の両方を確かめられた会話の記録と、前の版の一覧のその行だけ。1つでも確かめられなければ残す（次の起動でまた見る）。
 *  1. 新しい一覧（登録を外した分も含む）に同じ番号の会話があり、その会話自身の新しい保存が読めて正しい形（＝もう前の版の記録を読まない。loadRun）
 *  2. 前の版の記録にある本人と AI のやり取り・相談・成果物・各 AI とのやり取り・自動の記録の番号が全部、新しい保存にもある。
 *     下書きの文も新しい保存にある（＝取り込んだ後に前の版で進めた分が無い）。前の版が開いただけで足す知らせ（system）は数えない
 * 新しい一覧が無い・読めない、前の版の一覧に無い記録、壊れた記録の控え（.broken）、取り込みの控えには触らない。
 * 一覧の行は、記録を全部消せたことを確かめてから外す。読めない行・ほかの会社の行は元の形のまま残す。
 */
/** 鍵の並びに左右されない JSON（作業の記録の照合用）。 */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (isRecord(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/**
 * 0.10.2 までが会話の保存に残した、道具の引数の鍵を伏せる（起動時に1回。読み込む前に呼ぶ）。
 * 対象は「自動で通した記録」「自動で許可しました の知らせ」「許可の札の本文」「吹き出し」だけで、会話の発言は変えない。
 * 0.9.3 までの形の記録も対象。読めない保存・控えを書けなかった保存（guarded）・壊れた控え（.broken）には触らない。変わる物だけ書き戻す。
 */
export function maskSavedSecrets(): number {
  if (typeof window === "undefined" || removingWorktree()) return 0;
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      // 0.9.3 までの形の記録（RUN_PREFIX）も、同じ欄だけ伏せる（古い記録の片付けは伏せた形どうしで比べる）
      if (key && (key.startsWith(PROJECT_RUN) || key.startsWith(RUN_PREFIX)) && !key.endsWith(".broken") && !guarded.has(key)) keys.push(key);
    }
  } catch {
    return 0;
  }
  const part = (v: unknown): unknown => {
    if (!isRecord(v)) return v;
    const out: Record<string, unknown> = { ...v };
    if (Array.isArray(v.autoLog)) out.autoLog = v.autoLog.map((x) => isRecord(x) && typeof x.text === "string" ? { ...x, text: maskStoredAutoText(x.text) } : x);
    if (Array.isArray(v.notices)) out.notices = v.notices.map((x) => isRecord(x) && typeof x.text === "string" ? maskStoredNotice(x as Record<string, unknown> & { text: string }) : x);
    if (Array.isArray(v.permissions)) out.permissions = v.permissions.map((x) => {
      if (!isRecord(x) || x.questions) return x;
      const named = typeof x.toolName === "string" ? { ...x, toolName: maskStoredToolName(x.toolName) } : x;
      return typeof x.text === "string" && x.text ? { ...named, text: "", complete: undefined } : named;
    });
    if (isRecord(v.staff)) out.staff = Object.fromEntries(Object.entries(v.staff).map(([id, s]) => [id, isRecord(s) && s.bubble ? { ...s, bubble: null } : s]));
    return out;
  };
  let changed = 0;
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      const run: unknown = JSON.parse(raw);
      // 会話として読めない形は書き換えない（読み込みが壊れた控えを取るとき、元の中身を残すため）
      if (!isRecord(run) || typeof run.officeId !== "string" || (key !== PROJECT_RUN + run.officeId && key !== RUN_PREFIX + run.officeId) || !isRecord(run.staff) ||
        (run.deviceMove !== undefined && !restoreDeviceMove(run.deviceMove))) continue;
      const next = part(run) as Record<string, unknown>;
      if (isRecord(run.rewind) && isRecord(run.rewind.before)) next.rewind = { ...run.rewind, before: part(run.rewind.before) };
      const text = JSON.stringify(next);
      if (text === JSON.stringify(run)) continue;
      localStorage.setItem(key, text);
      changed++;
    } catch (error) {
      console.warn("保存した会話の鍵を伏せられませんでした", error);
    }
  }
  return changed;
}

export function pruneLegacyRecords(): { removed: string[]; kept: number } | null {
  if (typeof window === "undefined" || removingWorktree() || guarded.has(PROJECTS_KEY) || guarded.has(OFFICES_KEY)) return null;
  try {
    const saved = read<unknown>(PROJECTS_KEY);
    if (!validProjects(saved)) return null;
    const conversations = new Map(saved.flatMap((p) => p.conversations).map((o) => [o.id, o]));
    const rawList = localStorage.getItem(OFFICES_KEY);
    let list: unknown = null;
    try { list = rawList === null ? null : JSON.parse(rawList); } catch { list = null; }
    const listed = new Set(Array.isArray(list) ? list.filter(isRecord).map((o) => o.id).filter((id): id is string => typeof id === "string") : []);
    // 中身の印：番号だけでなく、発言・返事・成果物の場所まで比べる（同じ番号で返事だけ後から付いた相談を見落とさない）
    const sig = (x: Record<string, unknown>, field: string) => JSON.stringify([field, x.id, x.kind ?? x.role ?? null, x.text ?? null,
      x.reply ?? null, x.replyAt ?? null, x.at ?? null, x.staffId ?? null, x.file ?? null, stableJson(x.work ?? null),
      isRecord(x.artifact) ? x.artifact.target ?? x.artifact.name ?? null : null]);
    const sigs = (v: unknown, field: string, skipSystem = false) => (Array.isArray(v) ? v.filter(isRecord)
      .filter((x) => !(skipSystem && x.kind === "system")).map((x) => sig(x, field)) : []);
    // 自動で通した記録は、新しい保存と同じく鍵らしい文字を伏せた形で比べる（伏せたことで「写っていない」と読まない）
    const masked = (v: unknown) => (Array.isArray(v) ? v.map((x) => isRecord(x) && typeof x.text === "string" ? { ...x, text: maskStoredAutoText(x.text) } : x) : v);
    const contentOf = (run: Record<string, unknown> | object | undefined) => {
      const r = (run ?? {}) as Record<string, unknown>;
      const threads = isRecord(r.threads) ? Object.entries(r.threads).flatMap(([who, lines]) => sigs(lines, "thread:" + who)) : [];
      return [...sigs(r.log, "log", true), ...sigs(r.inbox, "inbox"), ...sigs(r.deliveries, "deliveries"), ...sigs(masked(r.autoLog), "autoLog"), ...threads];
    };
    // 確認の依頼は、見せるファイル・頼んだ AI・時刻まで同じときだけ「写った」とみなす
    const sameApproval = (a: unknown, b: unknown) => !isRecord(a) ||
      (isRecord(b) && a.id === b.id && a.title === b.title && a.body === b.body &&
        (a.file ?? null) === (b.file ?? null) && a.staffId === b.staffId && a.at === b.at);
    // 新しい保存は担当ごとの書きかけを持たないので、前の版に書きかけが残っていたら確かめられない＝残す
    const hasStaffDraft = (run: Record<string, unknown>) => isRecord(run.staff) &&
      Object.values(run.staff).some((s) => isRecord(s) && typeof s.draft === "string" && !!s.draft.trim());
    const removable = (id: string) => {
      const office = conversations.get(id);
      if (!office || !listed.has(id) || broken.includes(PROJECT_RUN + id + ".broken") || guarded.has(PROJECT_RUN + id)) return false;
      const ownRaw = localStorage.getItem(PROJECT_RUN + id);
      const oldRaw = localStorage.getItem(RUN_PREFIX + id);
      if (ownRaw === null || oldRaw === null) return false;
      const own: unknown = JSON.parse(ownRaw);
      const old: unknown = JSON.parse(oldRaw);
      if (!isRecord(own) || !isRecord(old) || old.officeId !== id) return false;
      // 読み戻した後に残る物とだけ比べる（読み戻しで捨てられる控えを根拠にしない）
      const mine = repairRun(own, office);
      if (!mine) return false;
      if (hasStaffDraft(old) || (typeof old.draft === "string" && old.draft.trim() && old.draft !== own.draft)) return false;
      if (!sameApproval(old.approval, mine.approval)) return false;
      // 止めた後に本人が再開できる指示（pausedRequests）も、中身ごと全部写っているときだけ
      const paused = (v: unknown) => (Array.isArray(v) ? v.map(stableJson) : []);
      const pausedHere = new Set(paused(mine.pausedRequests));
      if (paused(old.pausedRequests).some((p) => !pausedHere.has(p))) return false;
      const pending = Array.isArray(old.pending) ? old.pending : [];
      if (pending.some((p) => !(mine.pending ?? []).includes(p as string))) return false;
      const have = new Set([...contentOf(mine), ...contentOf(mine.rewind?.before)]);
      return contentOf(old).every((x) => have.has(x));
    };
    const removed: string[] = [];
    let kept = 0;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(RUN_PREFIX) && !key.endsWith(".broken")) keys.push(key);
    }
    for (const key of keys) {
      const id = key.slice(RUN_PREFIX.length);
      let ok = false;
      try { ok = removable(id); } catch { ok = false; }
      if (!ok) { kept++; continue; }
      localStorage.removeItem(key);
      if (localStorage.getItem(key) !== null) return null;
      removed.push(id);
    }
    // 記録を消した会話のうち、新しい一覧にある物だけ、前の版の一覧から外す（ほかの行は読めない物も元の形で残す）
    if (removed.length && Array.isArray(list)) {
      const gone = new Set(removed);
      const rest = list.filter((o) => !isRecord(o) || typeof o.id !== "string" || !gone.has(o.id));
      if (rest.length !== list.length) {
        const text = JSON.stringify(rest);
        localStorage.setItem(OFFICES_KEY, text);
        if (localStorage.getItem(OFFICES_KEY) !== text) return null;
      }
    }
    return { removed, kept };
  } catch (error) {
    console.warn("前の版の記録を片付けられませんでした", error);
    return null;
  }
}

/** 返事待ちの間に受けた別の仕事の記録（lib/office/jobs.ts）。形が違うものは捨てる。 */
type JobFields = "jobs" | "jobId" | "jobAt" | "busyNote" | "parallel" | "jobRev" | "ctx" | "leadTurn" | "stopping" | "pendingTriage" | "holdDelivery" | "heldDispatch" | "jobNote" | "questionJob" | "questionNote" | "questionId" | "autoAnswering" | "deferredAsks" | "asks" | "askPause";
function readJobs(s: Record<string, unknown>): Pick<OfficeRun, JobFields> {
  const out: Pick<OfficeRun, JobFields> = {};
  const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  if (count(s.jobRev)) out.jobRev = s.jobRev;
  if (count(s.ctx)) out.ctx = s.ctx;
  const turn = repairLeadTurn(s.leadTurn);
  if (turn) out.leadTurn = turn;
  if (Array.isArray(s.stopping)) {
    const stopping = s.stopping.filter((x): x is string => typeof x === "string").slice(0, 50);
    if (stopping.length) out.stopping = stopping;
  }
  if (s.pendingTriage === true) out.pendingTriage = true;
  if (s.holdDelivery === true) out.holdDelivery = true;
  if (Array.isArray(s.heldDispatch)) {
    const held = s.heldDispatch.flatMap((h): { staff: string; job?: string; task?: string; at: number }[] => {
      const x = h as Record<string, unknown> | null;
      if (!x || typeof x.staff !== "string" || !Number.isSafeInteger(x.at)) return [];
      return [{ staff: x.staff, at: x.at as number, ...(typeof x.job === "string" ? { job: x.job } : {}),
        ...(typeof x.task === "string" ? { task: x.task } : {}) }];
    }).slice(-20);
    if (held.length) out.heldDispatch = held;
  }
  if (typeof s.jobNote === "string" && s.jobNote) out.jobNote = s.jobNote.slice(0, 4000);
  if (typeof s.questionJob === "string" && s.questionJob && s.questionJob.length <= 80) out.questionJob = s.questionJob;
  if (out.questionJob && typeof s.questionNote === "string" && s.questionNote) out.questionNote = s.questionNote.slice(0, 4000);
  // 質問の番号が無い古い保存は、開いている質問が1件でも推し量って結び付けない（engine が宛先の決まらない記録として残す）
  if (out.questionJob && typeof s.questionId === "string" && s.questionId && s.questionId.length <= 80) out.questionId = s.questionId;
  // 前の版の、送り終えた知らせの無い完全自動の答え（読み込んだあと、engine が「届いたか分からない」記録として正本へ移す。自動では送り直さない）
  if (typeof s.autoAnswering === "string" && s.autoAnswering && s.autoAnswering.length <= 80) out.autoAnswering = s.autoAnswering;
  // 前の版の後送りの記録（読み込んだあと、engine が確認・質問の正本へ移す）
  const deferred = readDeferredAsks(s.deferredAsks);
  if (deferred) out.deferredAsks = deferred;
  // 確認・質問の正本（渡している途中の記録は、読み直した時点で「届いたか分からない」）
  const asks = readAsks(s.asks);
  if (asks) out.asks = asks;
  if (s.askPause === true) out.askPause = true;
  const jobs = repairJobs(s.jobs);
  if (jobs) out.jobs = jobs;
  if (typeof s.jobId === "string" && s.jobId && s.jobId.length <= 80) out.jobId = s.jobId;
  if (typeof s.jobAt === "number" && Number.isFinite(s.jobAt)) out.jobAt = s.jobAt;
  if (typeof s.busyNote === "string" && s.busyNote) out.busyNote = s.busyNote.slice(0, 4000);
  if (s.parallel === true) out.parallel = true;
  return out;
}
