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
 *    そのあと RUNner の依頼が始まっていない物だけを受ける（入った後に始まった依頼があれば、入った記録は無効）。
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
 * A を受けてよいか：「この仕事に入る」を押した後に書かれ、いまランナーが動かしている依頼が無く、
 * 入った後に RUNner の依頼が始まっていないこと（人のいない依頼が書いたメモで終了にしない）。
 * enteredAt＝入った時刻（覚えていなければ受けない）／noteMs＝ファイルの更新時刻／runOpen＝latestRunOpen の結果／
 * lastStartMs＝記録の中でいちばん新しい run.started の時刻（無ければ null）
 */
export function acceptDoneNote(enteredAt: number | undefined, noteMs: number, runOpen: boolean | null, lastStartMs: number | null = null): boolean {
  if (!enteredAt || !noteMs) return false;
  if (noteMs < enteredAt) return false;
  if (lastStartMs !== null && lastStartMs >= enteredAt) return false;
  return runOpen !== true;
}

/** 記録の中でいちばん新しい依頼の始まり（run.started の at）の時刻。無い・読めなければ null */
export function lastRunStartMs(text: string): number | null {
  let at: number | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{") || !line.includes('"run.started"')) continue;
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      if (o?.type !== "run.started") continue;
      const t = typeof o.at === "string" ? Date.parse(o.at) : NaN;
      if (Number.isFinite(t)) at = t;
    } catch {
      // 読めない行は飛ばす
    }
  }
  return at;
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

// ── 「この仕事に入る」を押した時刻（ゴールごと）。アプリを開き直しても受けられるよう、端末に覚える

const ENTERED_KEY = "unicrew.run.entered.v1";
const ENTERED_KEEP_MS = 14 * 24 * 60 * 60_000;

/** 端末に覚えられなかったときの控え（この起動の間だけ） */
const enteredMemo: Record<string, number> = {};

export function loadEntered(now = Date.now()): Record<string, number> {
  const fromMemo = Object.fromEntries(Object.entries(enteredMemo).filter(([, t]) => now - t < ENTERED_KEEP_MS));
  return { ...readEntered(now), ...fromMemo };
}

function readEntered(now: number): Record<string, number> {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(ENTERED_KEY) : null;
    const v: unknown = raw ? JSON.parse(raw) : {};
    const out: Record<string, number> = {};
    if (v && typeof v === "object") {
      for (const [k, t] of Object.entries(v as Record<string, unknown>)) if (GOAL_KEY.test(k) && typeof t === "number" && now - t < ENTERED_KEEP_MS) out[k] = t;
    }
    return out;
  } catch {
    return {};
  }
}

export function markEntered(key: string, at = Date.now()): void {
  if (!GOAL_KEY.test(key)) return;
  enteredMemo[key.toLowerCase()] = at;
  try {
    const cur = readEntered(at);
    cur[key.toLowerCase()] = at;
    localStorage.setItem(ENTERED_KEY, JSON.stringify(cur));
  } catch {
    // 覚えられなくても、この起動の間は動く（呼び出し側が手元にも持つ）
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

const pending = new Map<string, { label: string; at: number }>();
/** 結果を待つのをやめるまでの時間（ランナーが止まっていても、知らせを溜め続けない） */
export const DONE_WAIT_MS = 30 * 60_000;

export function trackDone(id: string, label: string, at = Date.now()): void {
  if (CONTROL_ID.test(id)) pending.set(id, { label, at });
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
//    同じ仕事（会社:始まりの時刻）は、アプリを開き直しても2回送らない

const TASK_KEY = "unicrew.run.taskdone.v1";
const TASK_KEEP_MS = 7 * 24 * 60 * 60_000;
export interface QueuedTask {
  key: string;
  title: string;
  summary: string;
  at: number;
  /** 置けた番号（まだなら無し） */
  sent?: string;
}
const taskMemo = new Map<string, QueuedTask>();

function readTasks(now: number): QueuedTask[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(TASK_KEY) : null;
    const v: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is QueuedTask => !!x && typeof x.key === "string" && typeof x.title === "string" && typeof x.summary === "string" && typeof x.at === "number" && now - x.at < TASK_KEEP_MS && (x.sent === undefined || typeof x.sent === "string"));
  } catch {
    return [];
  }
}

function writeTasks(list: QueuedTask[]): void {
  try {
    localStorage.setItem(TASK_KEY, JSON.stringify(list));
  } catch {
    // 覚えられなくても、この起動の間は控え（taskMemo）で送る
  }
}

/** 送り待ちの一覧（端末に覚えた物と、この起動の控え） */
export function loadTaskQueue(now = Date.now()): QueuedTask[] {
  const map = new Map(readTasks(now).map((x) => [x.key, x]));
  for (const [k, x] of taskMemo) if (now - x.at < TASK_KEEP_MS) map.set(k, { ...map.get(k), ...x, sent: x.sent ?? map.get(k)?.sent });
  return [...map.values()];
}

/** 送り待ちに足す。同じ仕事がもうあれば足さない（false） */
export function queueTaskDone(key: string, title: string, summary: string, at = Date.now()): boolean {
  const list = loadTaskQueue(at);
  if (list.some((x) => x.key === key)) return false;
  const item: QueuedTask = { key, title, summary, at };
  taskMemo.set(key, item);
  writeTasks([...readTasks(at), item]);
  return true;
}

/** 置けた（番号）ことを覚える */
export function markTaskSent(key: string, id: string, now = Date.now()): void {
  const memo = taskMemo.get(key);
  if (memo) taskMemo.set(key, { ...memo, sent: id });
  writeTasks(readTasks(now).map((x) => (x.key === key ? { ...x, sent: id } : x)));
}
