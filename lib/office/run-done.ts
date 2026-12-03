/**
 * UNICREW だけで終わった仕事を、ランナー経由で RUNner に「終了」と書き込むための部品（画面に触らない）。
 *
 * RUNner のチェックは通さず、UNICREW で終えたことをそのまま終了として書く（終わりの合図＝AI が自分で報告）。
 * 書き込むのはランナー（0.8.5〜）とサーバー。約束：
 * - 置き場：<作業の置き場>/.run-control/_done/<番号>.json（番号は [A-Za-z0-9_-]{1,64}・8KB まで・書き切ってから付け替える）
 * - 中身 A：{"kind":"goal_done","goal_key":"<ゴール8桁>","summary":"…"}
 *   ＝RUNner の仕事に「この仕事に入る」で入り、UNICREW で仕上げた → そのゴールを完了にする（チェックを通さない）
 * - 中身 B：{"kind":"task_done","title":"…","summary":"…","at":"ISO時刻"}
 *   ＝RUNner を通さず AI オフィスで始めて終えた → RUNner に済んだタスクとして書く
 * - 受け箱（_done）はランナーが作る（＝読むランナーがいる印）。UNICREW は作らない。無ければ A・B とも置かない
 * - ランナーは依頼が動いていない間も拾い、/api/run/runner/pc-done に送る（結び付けた鍵だけ）。
 *   結果は <作業の置き場>/.run-control/_done.log に {"type":"pc.done","id","ok","reason"?,"goal_id"?,"at"} の1行
 *
 * A の「AI が自分で報告」：「この仕事に入る」で開く会話に指示ファイル（DONE_HOWTO_NAME）を渡し、
 * 仕上がったら作業フォルダに DONE_NOTE_NAME を書いてもらう。UNICREW が見つけて、形を確かめてから受け箱に置く。
 * 🚨 RUNner が自動で動かした AI が同じファイルを書いても送らない＝「この仕事に入る」を押した後に書かれ、
 *    そのあと RUNner の依頼が始まっていない物だけを受ける（入ったときの記録の大きさから後ろに run.started があれば、入った記録は無効）。
 */

/** AI が仕上がったときに作業フォルダに書くファイル */
export const DONE_NOTE_NAME = ".unicrew-done.json";
/** 「この仕事に入る」で開く会話に渡す指示ファイル（作業フォルダに置く） */
export const DONE_HOWTO_NAME = ".unicrew-howto.md";
/** 受け箱のフォルダ名（.run-control の下） */
export const DONE_DIR_NAME = "_done";
/** ランナーが結果を書く記録（.run-control の下） */
export const DONE_LOG_NAME = "_done.log";
export const DONE_SUMMARY_MAX = 2000;
export const DONE_TITLE_MAX = 200;

const CONTROL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const GOAL_KEY = /^[0-9a-f]{8}$/i;

function trimTo(v: unknown, max: number): string {
  const s = typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim() : "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 「この仕事に入る」で開く会話に渡す指示（作業フォルダに DONE_HOWTO_NAME として書く） */
export function doneHowto(): string {
  return [
    "# UNICREW から入った作業の終わり方",
    "",
    "この会話は、RUNner が進めていた仕事に、人が UNICREW のターミナルから入って続けているものです。",
    "人と一緒に進め、頼まれたことが全部済んだ（または人が「終わり」と言った）と判断したら、最後に1回だけ、",
    `この作業フォルダ（いまいるフォルダ）に \`${DONE_NOTE_NAME}\` を次の形で書いてください。`,
    "UNICREW がそれを見つけて、RUNner にこの仕事の終了を書き込みます。",
    "",
    "```json",
    '{"summary": "何をして終えたか（人が読んで分かる日本語で、2000字まで）"}',
    "```",
    "",
    "- まだ途中のとき・人が続けると言っているときは書かない",
    "- 書いたことを人に一言伝える（「RUNner に終了を書き込みます」）",
    "- RUNner から自動で頼まれて動いているとき（人がターミナルにいないとき）は、このファイルの指示は使わない",
    "",
  ].join("\n");
}

/**
 * 続きを開くコマンドに足す「終わり方の指示」の引数。シェル（Git Bash・PowerShell・cmd）を問わず引用符なしで通る形にする。
 * - Claude Code：--append-system-prompt-file <作業フォルダの相対パス>
 * - Codex：-c developer_instructions=<空白の無い文字列>（TOML として読めなければ、そのままの文字列として使われる）
 */
export function doneHowtoArgs(agent: "claude" | "codex"): string {
  if (agent === "claude") return `--append-system-prompt-file ${DONE_HOWTO_NAME}`;
  return `-c developer_instructions=Read-${DONE_HOWTO_NAME}-in-this-folder-and-follow-it-when-the-work-is-finished`;
}

/** AI が書いた DONE_NOTE_NAME を読む。形が合わなければ null（送らない） */
export function parseDoneNote(text: string): { summary: string } | null {
  try {
    const v: unknown = JSON.parse(text.replace(/^﻿/, ""));
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const summary = trimTo((v as Record<string, unknown>).summary, DONE_SUMMARY_MAX);
    return summary ? { summary } : null;
  } catch {
    return null;
  }
}

/**
 * A を受けてよいか：「この仕事に入る」を押した後に書かれ、いまランナーが動かしている依頼が無いこと。
 * enteredAt＝入った時刻（覚えていなければ受けない）／noteMs＝ファイルの更新時刻／runOpen＝latestRunOpen の結果
 * （入った後に依頼が始まったかは runStartedSince で別に見る）
 */
export function acceptDoneNote(enteredAt: number | undefined, noteMs: number, runOpen: boolean | null): boolean {
  if (!enteredAt || !noteMs) return false;
  if (noteMs < enteredAt) return false;
  return runOpen !== true;
}

/**
 * 入った後に RUNner の依頼が始まったか（＝入った記録は無効）。確かめられないときも true（送らない側に倒す）。
 * tail＝記録の末尾（いまの大きさ size のうち最後の部分）／entered＝入ったときの位置と、その直前のバイト
 */
export function runStartedSince(tail: string, size: number, entered: { size: number; mark: string }): boolean {
  if (size < entered.size) return true; // 記録が作り直された
  const grown = size - entered.size;
  const bytes = new TextEncoder().encode(tail);
  const markLen = entered.mark.length / 2;
  if (grown + markLen > bytes.length) return true; // 入った後の分と照らし合わせる分を、全部は読めていない
  const at = bytes.length - grown;
  // 入ったときの直前のバイトが同じか（作り直された記録で、たまたま大きさが増えていた物を通さない）
  if (hex(bytes.slice(at - markLen, at)) !== entered.mark) return true;
  if (grown === 0) return false;
  const since = new TextDecoder().decode(bytes.slice(at));
  for (const raw of since.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{") || !line.includes('"run.started"')) continue;
    try {
      if ((JSON.parse(line) as Record<string, unknown>)?.type === "run.started") return true;
    } catch {
      // 書きかけ・読めない行：依頼の始まりかもしれないので、確かめられないとして扱う
      return true;
    }
  }
  return false;
}

/** 受け箱（<作業の置き場>/.run-control/_done）の場所。置き場が空なら null */
export function doneDir(runBase: string): string | null {
  const base = runBase.replace(/[\\/]+$/, "");
  return base ? `${base}/.run-control/${DONE_DIR_NAME}` : null;
}

/** 受け箱に置くファイルの場所。番号の形が合わなければ null */
export function donePath(runBase: string, id: string): string | null {
  const dir = doneDir(runBase);
  return dir && CONTROL_ID.test(id) ? `${dir}/${id}.json` : null;
}

/** ゴールの作業フォルダから、作業の置き場（1つ上）を出す。フォルダ名がゴールの番号でなければ null */
export function runBaseOf(goalFolder: string, key: string): string | null {
  if (!GOAL_KEY.test(key)) return null;
  const m = /^(.*)[\\/]([^\\/]+)$/.exec(goalFolder.replace(/[\\/]+$/, ""));
  return m && m[1] && m[2] === key ? m[1] : null;
}

/** 受け箱に置く中身（A）。形が合わなければ null */
export function goalDoneBody(key: string, summary: string): string | null {
  if (!GOAL_KEY.test(key)) return null;
  const s = trimTo(summary, DONE_SUMMARY_MAX);
  if (!s) return null;
  return fit({ kind: "goal_done", goal_key: key.toLowerCase(), summary: s });
}

/** 受け箱に置く中身（B）。題が空なら null */
export function taskDoneBody(title: string, summary: string, at: number): string | null {
  const t = trimTo(title.replace(/\s+/g, " "), DONE_TITLE_MAX);
  if (!t) return null;
  return fit({ kind: "task_done", title: t, summary: trimTo(summary, DONE_SUMMARY_MAX), at: new Date(at).toISOString() });
}

/** 8KB に収める（要約を縮めて入れ直す） */
function fit(o: { summary: string } & Record<string, unknown>): string | null {
  let body = JSON.stringify(o);
  let summary = o.summary;
  while (new TextEncoder().encode(body).length > 8192 && summary.length > 0) {
    summary = summary.slice(0, Math.floor(summary.length * 0.8));
    body = JSON.stringify({ ...o, summary: summary ? `${summary}…` : "" });
  }
  return new TextEncoder().encode(body).length <= 8192 ? body : null;
}

export interface DoneResult {
  ok: boolean;
  reason: string | null;
}

/** ランナーの結果の記録（_done.log）から、番号ごとの結果を読む */
export function doneResults(text: string): Record<string, DoneResult> {
  const out: Record<string, DoneResult> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      if (o?.type !== "pc.done" || typeof o.id !== "string" || !CONTROL_ID.test(o.id) || typeof o.ok !== "boolean") continue;
      out[o.id] = { ok: o.ok, reason: typeof o.reason === "string" && o.reason ? o.reason.slice(0, 200) : null };
    } catch {
      // 読めない行は飛ばす
    }
  }
  return out;
}

// ── 作業の置き場（オフィスの見張りが見つけた RUNner の作業フォルダ）を、オフィスの外（仕事の完了の知らせ）から使う

let runBaseDir: string | null = null;
export function setRunBase(dir: string | null): void {
  runBaseDir = dir ? dir.replace(/[\\/]+$/, "") : null;
}
export function getRunBase(): string | null {
  return runBaseDir;
}

// ── 「この仕事に入る」を押したとき（ゴールごと）。アプリを開き直しても受けられるよう、端末に覚える。
//    🚨 入った後に RUNner の依頼が始まったかは、時刻ではなく「入ったときの記録の大きさ」から後ろを見て決める
//       （時計が戻っても・記録が大きくなって先頭が切れても、取り違えない）

const ENTERED_KEY = "unicrew.run.entered.v3";
const ENTERED_KEEP_MS = 14 * 24 * 60 * 60_000;
export interface Entered {
  /** 入った時刻（メモがその後に書かれたかを見る） */
  at: number;
  /** 入ったときの記録（run.jsonl）の、最後の行の終わりまでの大きさ（バイト） */
  size: number;
  /** その直前のバイト（16進）。記録が作り直されていないかを照らし合わせる */
  mark: string;
  /**
   * 入ったゴールの作業フォルダ（sameFolder で比べる形に揃えたもの）。
   * 🚨 ゴールの番号だけで見分けない：別の置き場の同じ番号のフォルダのメモを、入った仕事として送らない（監査 r11〜r13）
   */
  folder: string;
}

/** 作業フォルダを比べる形に揃える（区切りの向き・末尾の区切り・大文字小文字＝Windows） */
export function folderId(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

const MARK_BYTES = 64;
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * 「この仕事に入る」の直前に読んだ記録の末尾（tail）と大きさ（size）から、覚える位置を作る。
 * 位置は最後の改行の直後（書きかけの行の途中にしない＝その行が依頼の始まりでも見落とさない）。作れなければ null（覚えない＝送らない）
 */
export function enterMark(tail: string, size: number): { size: number; mark: string } | null {
  const bytes = new TextEncoder().encode(tail);
  if (bytes.length > size) return null;
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] !== 0x0a) end--;
  // 最後の行に改行が無い：全体を読めていて、その行が読める JSON（書き終わった行）なら、末尾を位置にする
  if (end < bytes.length && bytes.length === size) {
    const last = new TextDecoder().decode(bytes.slice(end)).trim();
    let complete = false;
    try {
      complete = last.startsWith("{") && !!JSON.parse(last);
    } catch {
      complete = false;
    }
    if (complete) return { size, mark: hex(bytes.slice(Math.max(0, bytes.length - MARK_BYTES))) };
  }
  if (end === 0) return size === 0 ? { size: 0, mark: "" } : null;
  const cut = bytes.length - end; // 書きかけの行のバイト数
  return { size: size - cut, mark: hex(bytes.slice(Math.max(0, end - MARK_BYTES), end)) };
}

/** 端末に覚えられなかったときの控え（この起動の間だけ） */
const enteredMemo: Record<string, Entered> = {};

function isEntered(v: unknown): v is Entered {
  const o = v as Entered;
  return !!o && typeof o === "object" && typeof o.at === "number" && Number.isFinite(o.at) && typeof o.size === "number" && Number.isFinite(o.size) && o.size >= 0 && typeof o.mark === "string" && /^[0-9a-f]*$/.test(o.mark) && typeof o.folder === "string" && o.folder.length > 0;
}

export function loadEntered(now = Date.now()): Record<string, Entered> {
  const fromMemo = Object.fromEntries(Object.entries(enteredMemo).filter(([, e]) => now - e.at < ENTERED_KEEP_MS));
  return { ...readEntered(now), ...fromMemo };
}

function readEntered(now: number): Record<string, Entered> {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(ENTERED_KEY) : null;
    const v: unknown = raw ? JSON.parse(raw) : {};
    const out: Record<string, Entered> = {};
    if (v && typeof v === "object") {
      for (const [k, e] of Object.entries(v as Record<string, unknown>)) if (GOAL_KEY.test(k) && isEntered(e) && now - e.at < ENTERED_KEEP_MS) out[k] = { at: e.at, size: e.size, mark: e.mark, folder: e.folder };
    }
    return out;
  } catch {
    return {};
  }
}

/** pos＝enterMark の結果（作れなかったら覚えない＝送らない）。folder＝入ったゴールの作業フォルダ */
export function markEntered(key: string, pos: { size: number; mark: string } | null, folder: string, at = Date.now()): void {
  if (!GOAL_KEY.test(key) || !pos || !Number.isFinite(pos.size) || pos.size < 0 || !folder) return;
  const e: Entered = { at, size: pos.size, mark: pos.mark, folder: folderId(folder) };
  enteredMemo[key.toLowerCase()] = e;
  try {
    const cur = readEntered(at);
    cur[key.toLowerCase()] = e;
    localStorage.setItem(ENTERED_KEY, JSON.stringify(cur));
  } catch {
    // 覚えられなくても、この起動の間は控え（enteredMemo）で動く
  }
}

export function forgetEntered(key: string): void {
  delete enteredMemo[key.toLowerCase()];
  try {
    const cur = readEntered(Date.now());
    delete cur[key.toLowerCase()];
    localStorage.setItem(ENTERED_KEY, JSON.stringify(cur));
  } catch {
    // 消せなくても害は無い（14日で落ちる）
  }
}

// ── 置いた物の行方（ランナーの結果を待っている番号と、知らせに使う一言）。オフィスの見張りが _done.log を見て知らせる

/** base＝置いた置き場（結果はそこの _done.log に書かれる）。画面を作り直しても、この控えと同じ寿命で残る */
const pending = new Map<string, { label: string; at: number; base: string | null }>();
/** 結果を待つのをやめるまでの時間（ランナーが止まっていても、知らせを溜め続けない） */
export const DONE_WAIT_MS = 30 * 60_000;

export function trackDone(id: string, label: string, at = Date.now(), base: string | null = null): void {
  if (CONTROL_ID.test(id)) pending.set(id, { label, at, base });
}

/** 結果を読みに行く置き場（置いた所すべて。いまの置き場が変わっても読み続ける＝監査 r14・r15） */
export function pendingDoneBases(): string[] {
  return [...new Set([...pending.values()].map((p) => p.base).filter((b): b is string => !!b))];
}

/** 結果が出た物・待ちすぎた物を取り出す（取り出した物は待ち一覧から消える） */
export function settleDone(results: Record<string, DoneResult>, now = Date.now()): { id: string; label: string; result: DoneResult | null }[] {
  const out: { id: string; label: string; result: DoneResult | null }[] = [];
  for (const [id, p] of [...pending]) {
    const r = results[id];
    if (r) out.push({ id, label: p.label, result: r });
    else if (now - p.at > DONE_WAIT_MS) out.push({ id, label: p.label, result: null });
    else continue;
    pending.delete(id);
  }
  return out;
}

export function hasPendingDone(): boolean {
  return pending.size > 0;
}

// ── B（AI オフィスで終えた仕事）の送り待ち。置けたときだけ「送った」にする（置き場がまだ分からない・一時的に書けないときは次の回に送る）。
//    🚨 番号は送り待ちに足したときに決めて覚える＝同じ仕事は何度置き直しても同じ番号（窓が2つ・印を覚えられなかったときも、ランナーが同じ番号を1回だけ書く）

const TASK_KEY = "unicrew.run.taskdone.v2";
/** 送った物を覚えておく期間（同じ仕事を2回足さないため）。送っていない物は期限で消さない */
const TASK_KEEP_MS = 30 * 24 * 60 * 60_000;
/** 覚えておく送った物の上限（古い物から落とす。送っていない物は落とさない） */
const TASK_MAX = 200;
export interface QueuedTask {
  key: string;
  /** 受け箱に置く番号（足したときに決める） */
  id: string;
  title: string;
  summary: string;
  at: number;
  /** 置けた（送った）か */
  sent?: boolean;
}
const taskMemo = new Map<string, QueuedTask>();

function isTask(x: unknown): x is QueuedTask {
  const o = x as QueuedTask;
  return !!o && typeof o.key === "string" && typeof o.id === "string" && /^u[a-z0-9_]{1,64}$/.test(o.id) && typeof o.title === "string" && typeof o.summary === "string" && typeof o.at === "number" && (o.sent === undefined || typeof o.sent === "boolean");
}

function keep(x: QueuedTask, now: number): boolean {
  return !x.sent || now - x.at < TASK_KEEP_MS;
}

function readTasks(now: number): QueuedTask[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(TASK_KEY) : null;
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter(isTask).filter((x) => keep(x, now)) : [];
  } catch {
    return [];
  }
}

function writeTasks(list: QueuedTask[]): boolean {
  // 端末に覚え損ねた物（控えにだけある物）も一緒に書き直す（容量が戻ったら、次に書くときに取り戻す）
  const keys = new Set(list.map((x) => x.key));
  for (const x of taskMemo.values()) if (!keys.has(x.key)) list = [...list, x];
  // 落とすのは送った物だけ（送っていない物は件数で切らない）
  const unsent = list.filter((x) => !x.sent);
  const trimmed = [...unsent, ...list.filter((x) => x.sent).slice(-Math.max(0, TASK_MAX - unsent.length))];
  try {
    localStorage.setItem(TASK_KEY, JSON.stringify(trimmed));
    return true;
  } catch {
    // 覚えられなくても、この起動の間は控え（taskMemo）で動く。呼び出し側に知らせる
    return false;
  }
}

/** 端末に覚え損ねた送り待ちがあるか（容量不足など）。アプリを閉じると消えるので知らせに使う */
let unsaved = false;
export function taskQueueUnsaved(): boolean {
  return unsaved;
}

/** 送り待ちの一覧（端末に覚えた物と、この起動の控え。控えの「送った」が優先） */
export function loadTaskQueue(now = Date.now()): QueuedTask[] {
  const map = new Map(readTasks(now).map((x) => [x.key, x]));
  for (const [k, x] of taskMemo) if (keep(x, now)) map.set(k, { ...x, sent: x.sent || map.get(k)?.sent });
  return [...map.values()];
}

/** 送り待ちに足す。同じ仕事がもうあれば足さない（false） */
export function queueTaskDone(key: string, id: string, title: string, summary: string, at = Date.now()): boolean {
  const list = loadTaskQueue(at);
  if (list.some((x) => x.key === key)) return false;
  const item: QueuedTask = { key, id, title, summary, at };
  if (!isTask(item)) return false;
  taskMemo.set(key, item);
  unsaved = !writeTasks([...readTasks(at), item]);
  return true;
}

/** 置けたことを覚える（端末に覚えられなくても、この起動の間は控えで2回置かない） */
export function markTaskSent(key: string, now = Date.now()): void {
  const cur = taskMemo.get(key) ?? readTasks(now).find((x) => x.key === key);
  if (cur) taskMemo.set(key, { ...cur, sent: true });
  unsaved = !writeTasks(readTasks(now).map((x) => (x.key === key ? { ...x, sent: true } : x)));
}
