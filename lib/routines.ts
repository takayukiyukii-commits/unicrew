"use client";

import { nanoid } from "nanoid";

import { removingWorktree } from "./worktree-window";
import { isRoutineTarget, sameTarget, type RoutineTarget } from "./routine-target";

/** 起動中に毎分確認する。送り先を固定した予定は、その会話で受け取れたときだけ記録する。 */

/**
 * 予定の型（2026-12-13 段1で拡張）。
 * - daily：毎日 hour:minute
 * - weekdays：月〜金の hour:minute
 * - weekly：days（0＝日〜6＝土）の hour:minute
 * - interval：everyHours 時間ごと（hour/minute は使わないが、前の版で読めるよう 0 を入れておく）
 * 🚨 前の版（daily だけ）に戻しても読めるよう、hour/minute は全部の型で持つ
 */
export type RoutineScheduleType = "daily" | "weekdays" | "weekly" | "interval" | "once";

export interface RoutineSchedule {
  type: RoutineScheduleType;
  /** 一回だけ動かす端末の現地日付。繰り返しの予定では使わない。 */
  date?: string;
  /** 0-23 */
  hour: number;
  /** 0-59 */
  minute: number;
  /** weekly のときの曜日（0＝日曜〜6＝土曜）。 */
  days?: number[];
  /** interval のときの間隔（1〜24 時間）。 */
  everyHours?: number;
  /** ISO日付（YYYY-MM-DD）。最後に発火した日。同日重複発火を防ぐ。 */
  lastFiredDay?: string;
  /** interval のとき、最後に動かした時刻（ミリ秒）。 */
  lastFiredAt?: number;
}

export const INTERVAL_HOURS_MIN = 1;
export const INTERVAL_HOURS_MAX = 24;

/** 予定の型が読めるものか（知らない型は「毎日」として扱わず、読み飛ばす）。 */
/** 日付の繰り上がりや夏時間の欠けた時刻を黙って別の時刻に変えない。 */
export function onceAt(day: unknown, hour: unknown, minute: unknown): Date | null {
  if (typeof day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day) ||
      typeof hour !== "number" || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      typeof minute !== "number" || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, m - 1, d, hour, minute);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d &&
    date.getHours() === hour && date.getMinutes() === minute ? date : null;
}

function isValidSchedule(sc: Record<string, unknown>): boolean {
  const type = sc.type ?? "daily";
  if (type === "once") return !!onceAt(sc.date, sc.hour, sc.minute) &&
    (sc.lastFiredAt === undefined || Number.isSafeInteger(sc.lastFiredAt));
  if (sc.date !== undefined) return false;
  if (type === "daily" || type === "weekdays") return true;
  if (type === "weekly") {
    return Array.isArray(sc.days) && sc.days.length > 0
      && sc.days.every((d) => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6);
  }
  if (type === "interval") {
    const h = sc.everyHours;
    return typeof h === "number" && Number.isInteger(h) && h >= INTERVAL_HOURS_MIN && h <= INTERVAL_HOURS_MAX;
  }
  return false;
}

export interface Routine {
  id: string;
  /** ボードに表示する短い名前 */
  label: string;
  /** 旧版の保存との互換用。送り先には使わない。 */
  threadId?: string;
  /** 未指定なら従来どおり実行時に選択中の会話。 */
  target?: RoutineTarget;
  /** 会話の道具から作った場合だけ、確認時の担当・手順・権限を実行直前に照合する。 */
  reviewedTeam?: string;
  /** 作業用の別フォルダを指定し、本人が選んだ予定のみ。 */
  background?: boolean;
  /** 実行するプロンプト（AIオフィスの取りまとめ役へ送る） */
  prompt: string;
  schedule: RoutineSchedule;
  /** false なら一時停止（次回実行をスキップ） */
  enabled: boolean;
  createdAt: number;
}

/**
 * - guarded＝0.10.0で日時・担当・使用する接続を照合できない予定。旧版で他の予定を編集しても残す。
 * - v2＝0.10.0で実行できる予定（平日・曜日・何時間ごとを含む）。
 * - v1＝前の版が読む保存先。「毎日」の予定だけを書く。
 *   前の版は型を見ずに全部を「毎日」として動かすため、ここに曜日指定や何時間ごとを置くと、指定していない日に動いてしまう
 * 前の版に戻して変えた分は、最後に見た v1 の控え（STORAGE_KEY_COPY）と今の v1 の違いで見つけ、毎日の予定にだけ取り込む
 */
export const STORAGE_KEY_V2 = "unicrew.routines.v2";
export const GUARDED_ROUTINES = "unicrew.routines.guarded.v1";
/** 2つの保存先を続けて書き換える間だけ置く控え。途中で終わっても、次に読むときに変更を最後まで済ませる。 */
const ROUTINES_CHANGE = "unicrew.routines.change.v1";
export const ROUTINES_UPDATED = "unicrew:routines-updated";
const STORAGE_KEY = "unicrew.routines.v1";
const STORAGE_KEY_COPY = "unicrew.routines.v1.copy";

/**
 * 保存できなかったとき（保存先がいっぱい等）に、「いつ動かしたか」だけをアプリの中で覚えておく。
 * 🚨 無いと「実行済み」を書けないまま、次の確認（1分ごと）で同じ指示をまた送ってしまう（2026-12-13 監査）
 * 🚨 一覧の全体は覚えない（別の窓・別の起動で消した・止めた予定を、古い写しで生き返らせないため）。
 *    読むたびに保存先を読み、同じ ID の予定にだけ「いつ動かしたか」を重ねる
 */
const unsavedFired = new Map<string, Pick<RoutineSchedule, "lastFiredDay" | "lastFiredAt"> & { sig: string }>();

/** 予定の中身（型・時刻・曜日・間隔・作った時刻）。これが変わった予定には、覚えている記録を重ねない */
function scheduleSig(r: Routine): string {
  const sc = r.schedule;
  return JSON.stringify([r.target ?? null, r.createdAt, sc.type ?? "daily", sc.hour, sc.minute, sc.days ?? null, sc.everyHours ?? null, sc.date ?? null]);
}

export function loadRoutines(): Routine[] {
  const list = loadSavedRoutines();
  if (unsavedFired.size === 0) return list;
  // 保存先から消えた予定の記録は捨てる（同じ ID で作り直したものに、古い記録を重ねない）
  const ids = new Set(list.map((r) => r.id));
  for (const id of [...unsavedFired.keys()]) if (!ids.has(id)) unsavedFired.delete(id);
  return list.map((r) => {
    const f = unsavedFired.get(r.id);
    if (!f || f.sig !== scheduleSig(r)) return r;
    const day = [r.schedule.lastFiredDay, f.lastFiredDay].filter(Boolean).sort().pop();
    const at = Math.max(r.schedule.lastFiredAt ?? 0, f.lastFiredAt ?? 0) || undefined;
    return { ...r, schedule: { ...r.schedule, lastFiredDay: day, lastFiredAt: at } };
  });
}

function needsNewVersion(row: Routine) {
  return row.schedule.type === "once" || row.reviewedTeam !== undefined || row.target?.connections !== undefined;
}

// 旧版で読めない予定は別に保存し、表示するときだけもとの並びに戻す。
function guardedRows(raw: string | null) {
  if (raw === null) return [];
  const rows = readRows(raw);
  if (!rows || rows.length !== JSON.parse(raw).length) return null;
  let last = -1;
  const seen = new Set<string>();
  const result: { position: number; item: Routine }[] = [];
  for (const row of rows) {
    const { guardedPosition: position, ...item } = row as Routine & { guardedPosition: number };
    if (!Number.isSafeInteger(position) || position <= last || !needsNewVersion(item) || seen.has(item.id)) return null;
    seen.add(item.id);
    result.push({ position, item });
    last = position;
  }
  return result;
}

/** 利用者が変える所が同じか（いつ動かしたかは数えない）。どちらも readRows で読んだ形で比べる。 */
const sameWork = (a: Routine, b: Routine) => a.enabled === b.enabled && a.label === b.label && a.prompt === b.prompt &&
  !!a.background === !!b.background && JSON.stringify(a.target ?? null) === JSON.stringify(b.target ?? null) &&
  JSON.stringify([a.schedule.type ?? "daily", a.schedule.hour, a.schedule.minute, a.schedule.days, a.schedule.everyHours]) ===
  JSON.stringify([b.schedule.type ?? "daily", b.schedule.hour, b.schedule.minute, b.schedule.days, b.schedule.everyHours]);

type Stored = { rows: string | null; guarded: string | null };

/** いま入っている2つの保存先を読む。書き換えの途中で終わっていたら、変更を済ませた形で返す（ここでは書かない）。 */
function storedPair(): Stored {
  const rows = localStorage.getItem(STORAGE_KEY_V2), guarded = localStorage.getItem(GUARDED_ROUTINES);
  let change: { before: Stored; after: Stored };
  try { change = JSON.parse(localStorage.getItem(ROUTINES_CHANGE) ?? "null"); } catch { return { rows, guarded }; }
  if (!change?.before || !change.after) return { rows, guarded };
  const { before, after } = change;
  if (guarded !== before.guarded && guarded !== after.guarded) return { rows, guarded };
  if (rows === before.rows) return after;
  // 中断のあと0.10.0でほかの予定を変えた。その変更を残し、移した予定だけを新しい側へそろえる。
  const moved = guardedRows(after.guarded), earlier = guardedRows(before.guarded);
  if (!moved || !earlier || !readRows(rows) || !readRows(after.rows)) return { rows, guarded };
  const current = JSON.parse(rows!) as Routine[];
  const known = new Map(readRows(rows)!.map((r) => [r.id, r]));
  // 移す途中の予定そのものを、あとから0.10.0で変えていたら、そちらを残す。止めた予定を勝手に動かさない。
  const was = new Map((readRows(before.rows) ?? []).map((r) => [r.id, r]));
  const edited = new Set(moved.map(({ item }) => item.id).filter((id) => {
    const a = known.get(id), b = was.get(id);
    return !!a && !!b && !sameWork(a, b);
  }));
  const separate = new Set(moved.map((r) => r.item.id).filter((id) => !edited.has(id)));
  // 旧版で消したのか、移し終えた直後に終わったのか区別できないときも、止めた状態で残す。
  const kept = (JSON.parse(after.guarded ?? "[]") as Routine[]).filter((r) => !edited.has(r.id))
    .map((r) => was.has(r.id) && !known.has(r.id) ? { ...r, enabled: false } : r);
  // 専用の保存先から先に消えていた予定は戻す。旧版で消したのか区別できないので、止めた状態にする。
  const back = guarded === after.guarded ? (JSON.parse(after.rows!) as Routine[]).filter((r) =>
    !known.has(r.id) && earlier.some(({ item }) => item.id === r.id)).map((r) => ({ ...r, enabled: false })) : [];
  return { rows: JSON.stringify([...current.filter((r) => !separate.has(r?.id)), ...back]), guarded: kept.length ? JSON.stringify(kept) : null };
}

const put = (key: string, value: string | null) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);

/** 途中で終わった書き換えを保存先へ反映する。容量不足なら控えを残したまま例外になる。 */
function finishChange() {
  if (localStorage.getItem(ROUTINES_CHANGE) === null) return;
  const { rows, guarded } = storedPair();
  if (localStorage.getItem(GUARDED_ROUTINES) !== guarded) put(GUARDED_ROUTINES, guarded);
  if (localStorage.getItem(STORAGE_KEY_V2) !== rows) put(STORAGE_KEY_V2, rows);
  localStorage.removeItem(ROUTINES_CHANGE);
}

/** 同じ予定が両方の保存先にある、または専用の保存先を読めないとき false。空の一覧と区別し、上書きを断る。 */
export function routinesReadable(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const { rows, guarded } = storedPair();
    const separate = guardedRows(guarded);
    const regular = new Set(readRows(rows ?? localStorage.getItem(STORAGE_KEY))?.map((r) => r.id));
    return !!separate && !separate.some(({ item }) => regular.has(item.id));
  } catch { return false; }
}

// 会話や作業場所を移す前に、どちらかの保存先を読めなければ移動を止める。
export function storedRoutineRecords(): unknown {
  const { rows, guarded } = storedPair();
  const regular: unknown = JSON.parse(rows ?? localStorage.getItem(STORAGE_KEY) ?? "[]");
  const separate = guardedRows(guarded);
  return Array.isArray(regular) && separate ? [...regular, ...separate.map(r=>r.item)] : null;
}

function loadSavedRoutines(): Routine[] {
  if (typeof window === "undefined") return [];
  try {
    const previous = localStorage.getItem(STORAGE_KEY);
    const { rows: saved, guarded } = storedPair();
    const current = readRows(saved ?? previous) ?? [];
    const separate = guardedRows(guarded);
    if (!separate) return [];
    const existing = new Set(current.map(row => row.id));
    for (const { position, item } of separate) {
      // 控えの無い重なりは、どちらが新しいか決められない。両方を実行せず、保存も断る。
      if (existing.has(item.id)) return [];
      current.splice(position, 0, item);
    }
    if (saved === null) return current;
    const copy = localStorage.getItem(STORAGE_KEY_COPY);
    const changed = copy === previous ? null : readRows(previous);
    return changed ? mergePrevious(current, changed, readRows(copy)) : current;
  } catch {
    return [];
  }
}

/** 一部だけ読めた状態から上書きしない。確認が終わったときに同じ記録かも調べる。 */
export function routineSnapshot() {
  try {
    if (!routinesReadable()) return null;
    const { rows: saved, guarded } = storedPair();
    const raw = [saved, localStorage.getItem(STORAGE_KEY), localStorage.getItem(STORAGE_KEY_COPY), guarded];
    for (const text of raw) {
      if (text === null) continue;
      const parsed = readRows(text);
      if (!parsed || parsed.length !== JSON.parse(text).length || new Set(parsed.map((r) => r.id)).size !== parsed.length) return null;
    }
    const rows = loadRoutines();
    if (new Set(rows.map((r) => r.id)).size !== rows.length) return null;
    return { rows, stamp: JSON.stringify([raw, rows]) };
  } catch { return null; }
}

/** 前の版が読み書きできる予定か（宛先なし・毎日だけ）。 */
function isPlainDaily(r: Routine): boolean {
  return r.target === undefined && (r.schedule.type ?? "daily") === "daily";
}

/**
 * 前の版で変えられた v1 を取り込む。書き込まないので、何度読んでも同じ結果になる。
 * 控え（base）があれば、控えから変わった所だけを前の版の操作として扱う。v1 に書けなかった予定を「消された」と読まないため。
 * 控えが無い保存では消したのか書けなかったのか分からない。予定は残し、どちらかで止まっている物は止めておく
 */
function mergePrevious(current: Routine[], previous: Routine[], base: Routine[] | null): Routine[] {
  const byId = (list: Routine[]) => new Map(list.map((r) => [r.id, r]));
  const now = byId(previous);
  const before = base && byId(base);
  const untouched = (a: Routine, b: Routine | undefined) => !!b && a.enabled === b.enabled && a.label === b.label &&
    a.prompt === b.prompt && a.schedule.hour === b.schedule.hour && a.schedule.minute === b.schedule.minute;
  const kept = current.flatMap((r): Routine[] => {
    if (!isPlainDaily(r)) return [r];
    const old = now.get(r.id);
    if (!old) return !before ? [{ ...r, enabled: false }] : before.has(r.id) ? [] : [r];
    // どちらの版で動かした日も数える（同じ日に二度動かさない）
    const lastFiredDay = [r.schedule.lastFiredDay, old.schedule.lastFiredDay].filter(Boolean).sort().pop();
    if (untouched(old, before?.get(r.id))) return [{ ...r, schedule: { ...r.schedule, lastFiredDay } }];
    return [{ ...r, label: old.label, prompt: old.prompt, enabled: old.enabled && (!!before || r.enabled),
      schedule: { ...r.schedule, hour: old.schedule.hour, minute: old.schedule.minute, lastFiredDay } }];
  });
  const ids = new Set(current.map((r) => r.id));
  // 控えのままの物が v2 に無いのは、いまの版で消したあと v1 に書けなかったとき。戻さない
  const added = previous.filter((r) => !ids.has(r.id) && !untouched(r, before?.get(r.id)));
  return [...added, ...kept];
}

/** 起動したときに1回、前の版で変えた分を保存まで済ませる（v2 を直接読む所にも同じ内容を見せるため）。 */
export function adoptPreviousRoutines(): void {
  if (typeof window === "undefined") return;
  try {
    finishChange();
    const previous = localStorage.getItem(STORAGE_KEY);
    if (previous === null || readRows(localStorage.getItem(STORAGE_KEY_V2)) === null ||
        previous === localStorage.getItem(STORAGE_KEY_COPY)) return;
    const snapshot = routineSnapshot();
    if (snapshot) saveRoutines(snapshot.rows, false);
  } catch (err) {
    console.warn("以前の版で変えた定期予定を取り込めませんでした", err);
  }
}

/** 保存の文字列から、使える予定だけを読む。一覧として読めないときは null。 */
function readRows(raw: string | null): Routine[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    // 監査（ファイルタブR1）: 非配列や schedule 欠落の要素で管理画面・発火判定が
    // TypeError で落ちるのを防ぐ。要素スキーマ（id/prompt/enabled/schedule）を検証。
    if (!Array.isArray(parsed)) return null;
    // 旧版は未知の予定を無視する。宛先だけが欠けた記録を「選択中」扱いにしない。
    return parsed.map((row) => {
      if (row?.schedule?.type === "fixed") {
        if (!isRoutineTarget(row.target)) return null;
        return { ...row, schedule: row.schedule.plan };
      }
      return row && typeof row === "object" && "target" in row ? null : row;
    }).filter((r): r is Routine => {
      if (!r || typeof r !== "object") return false;
      const o = r as Record<string, unknown>;
      const sc = o.schedule as Record<string, unknown> | undefined;
      return (
        typeof o.id === "string" &&
        typeof o.prompt === "string" &&
        typeof o.enabled === "boolean" &&
        (o.reviewedTeam === undefined || (isRoutineTarget(o.target) && typeof o.reviewedTeam === "string" && /^[0-9a-f]{64}$/.test(o.reviewedTeam))) &&
        (o.background === undefined || o.background === false ||
          (o.background === true && isRoutineTarget(o.target) && !!o.target.root)) &&
        !!sc &&
        typeof sc === "object" &&
        typeof sc.hour === "number" &&
        Number.isInteger(sc.hour) && sc.hour >= 0 && sc.hour <= 23 &&
        typeof sc.minute === "number" &&
        Number.isInteger(sc.minute) && sc.minute >= 0 && sc.minute <= 59 &&
        isValidSchedule(sc)
      );
    });
  } catch {
    return null;
  }
}

// 別の型に変更する場合は移動先に先に書く。片方の保存が失敗したら先に書いた側を戻す。
// 両方を変えるときは先に控えを置く。途中でアプリが終わっても storedPair が変更を済ませた形で読む。
function storeSchedules(rows: Routine[]) {
  finishChange();
  if (!routinesReadable()) return false;
  const oldExtra = localStorage.getItem(GUARDED_ROUTINES);
  const oldRows = localStorage.getItem(STORAGE_KEY_V2);
  const protectedBefore = guardedRows(oldExtra);
  if (!protectedBefore || new Set(rows.map(r=>r.id)).size !== rows.length) return false;
  const encode = (r:Routine) => r.target === undefined ? r : { ...r, schedule: { type:"fixed", plan:r.schedule } };
  const regular = JSON.stringify(rows.filter(row=>!needsNewVersion(row)).map(encode));
  const extra = rows.flatMap((row,guardedPosition)=>needsNewVersion(row) ? [{...encode(row),guardedPosition}] : []);
  const guarded = extra.length ? JSON.stringify(extra) : null;
  if (!guardedRows(guarded)) return false;
  const both = oldRows !== regular && oldExtra !== guarded;
  if (both) localStorage.setItem(ROUTINES_CHANGE, JSON.stringify({
    before: { rows: oldRows, guarded: oldExtra }, after: { rows: regular, guarded } }));
  const entries = [
    { key: STORAGE_KEY_V2, before: oldRows, after: regular },
    { key: GUARDED_ROUTINES, before: oldExtra, after: guarded },
  ];
  const ids = new Set(protectedBefore.map(r=>r.item.id));
  if (extra.some(r => !ids.has(r.id))) entries.reverse();
  const [first,second] = entries;
  try {
    if (first.before !== first.after) put(first.key,first.after);
    if (second.before !== second.after) put(second.key,second.after);
  } catch (error) {
    if (first.before !== first.after && localStorage.getItem(first.key) === first.after) put(first.key,first.before);
    if (both) localStorage.removeItem(ROUTINES_CHANGE);
    throw error;
  }
  if (both) localStorage.removeItem(ROUTINES_CHANGE);
  return true;
}

/** 保存する。書けなかったら false（そのときもアプリが動いている間は「いつ動かしたか」を覚えて、同じ指示を二度送らない） */
export function saveRoutines(list: Routine[], rememberOnFailure = true): boolean {
  if (typeof window === "undefined" || removingWorktree()) return false;
  // 0.6.3 以前は threadId が無い定期実行を読み飛ばし、次の保存で消してしまう。前の版に戻しても残るよう、空の値を入れておく
  const withThread = list.map((r) => ({ ...r, threadId: r.threadId ?? "" }));
  let ok = true;
  try {
    ok = storeSchedules(withThread);
  } catch {
    ok = false;
  }
  if (ok) {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(withThread.filter(isPlainDaily)),
      );
    } catch (err) {
      console.warn("以前の版向けの定期予定を更新できませんでした", err);
    }
    try {
      // v1 に書けなかったときも、いま入っている v1 は読み終えた物として控える（次に読むとき、古い v1 で v2 を戻さない）
      const previous = localStorage.getItem(STORAGE_KEY);
      if (previous !== null) localStorage.setItem(STORAGE_KEY_COPY, previous);
    } catch (err) {
      console.warn("以前の版向けの定期予定の控えを残せませんでした", err);
    }
    unsavedFired.clear();
  } else if (rememberOnFailure) {
    for (const r of list) unsavedFired.set(r.id, { lastFiredDay: r.schedule.lastFiredDay, lastFiredAt: r.schedule.lastFiredAt, sig: scheduleSig(r) });
  }
  window.dispatchEvent(new Event(ROUTINES_UPDATED));
  return ok;
}

export function newRoutineId(): string {
  return "rt-" + nanoid(8);
}

export function todayStamp(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 指定時刻にこのルーティーンが発火すべきかを判定する。
 * - enabled でない → false
 * - 一度だけの予定と経過時間の予定は、実行済みの時刻から判定する。
 * - 日時指定の繰り返しは、当日分をまだ実行していなければ時刻を過ぎても対象にする。
 * - 分の先頭に合わせて確認する。スリープや作業中の場合には遅れることがある。
 */
export function shouldFire(routine: Routine, now: Date = new Date()): boolean {
  if (!routine.enabled) return false;
  const sc = routine.schedule;
  if (sc.type === "once") {
    const date = onceAt(sc.date, sc.hour, sc.minute);
    return !!date && sc.lastFiredAt === undefined && now.getTime() >= date.getTime();
  }
  if (sc.type === "interval") {
    const every = (sc.everyHours ?? 0) * 60 * 60 * 1000;
    if (every <= 0) return false;
    // 最後に動かした時刻が無い（作った直後の印が無い）ときは、作った時刻から数える
    const last = sc.lastFiredAt ?? routine.createdAt;
    return now.getTime() - last >= every;
  }
  if (!runsOnDay(sc, now.getDay())) return false;
  const today = todayStamp(now);
  if (routine.schedule.lastFiredDay === today) return false;
  // hour/minute 一致 or 過ぎている（同日中で未発火なら発火する：起動時に過去時刻を回収する挙動）
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const targetMinutes =
    routine.schedule.hour * 60 + routine.schedule.minute;
  return nowMinutes >= targetMinutes;
}

/**
 * 監査（ファイルタブR3）: 新規作成時、当日の指定時刻を既に過ぎている場合に
 * セットする lastFiredDay を返す。shouldFire は「同日で未発火なら過去時刻を回収」
 * する仕様のため、これが無いと 18:00 に 09:00 のルーティーンを作った瞬間に発火する。
 * 未来時刻なら undefined（当日中に正常に発火させる）。
 */
export function initialLastFiredDay(
  hour: number,
  minute: number,
  now: Date = new Date(),
): string | undefined {
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const targetMinutes = hour * 60 + minute;
  return nowMinutes >= targetMinutes ? todayStamp(now) : undefined;
}

export type RoutinePlan = Pick<RoutineSchedule, "type" | "hour" | "minute" | "days" | "everyHours" | "date">;

/** 型ごとに、動く時に使う値だけを比べる。 */
function samePlan(a: RoutinePlan, b: RoutinePlan): boolean {
  const key = (p: RoutinePlan) => {
    const type = p.type ?? "daily";
    if (type === "interval") return JSON.stringify([type, p.everyHours]);
    if (type === "once") return JSON.stringify([type, p.date, p.hour, p.minute]);
    return JSON.stringify([type, p.hour, p.minute, type === "weekly" ? [...new Set(p.days)].sort() : null]);
  };
  return key(a) === key(b);
}

/** 直す前と、名前・指示・予定・送り先が同じか。一時停止・裏で動かすか・いつ動いたかの違いは見ない。 */
export function sameRoutine(a: Routine, b: Routine): boolean {
  return a.id === b.id && a.createdAt === b.createdAt && a.label === b.label && a.prompt === b.prompt &&
    samePlan(a.schedule, b.schedule) && (a.target ? sameTarget(a.target, b.target ?? null) : !b.target);
}

/**
 * 直した予定に「いつ動いたか」を引き継ぐ。同じ日に二度動かさず、保存した瞬間にも動かさない。
 * 🚨 lastFiredDay だけの印は、登録・変更した時に時刻を過ぎていた印（まだ動いていない）。動いた印には lastFiredAt も付く
 */
export function reschedule(before: RoutineSchedule, plan: RoutinePlan, now: Date = new Date()): RoutineSchedule {
  if (samePlan(before, plan)) return before;
  if (plan.type === "once") return { ...plan };
  // 本当に動いた日だけを残す。登録した時の印を「最後に頼んだ日」と見せない
  const fired = before.lastFiredAt === undefined ? undefined : before.lastFiredDay;
  if (plan.type === "interval") return { ...plan, lastFiredDay: fired, lastFiredAt: now.getTime() };
  if (fired === todayStamp(now)) return { ...plan, lastFiredDay: fired, lastFiredAt: before.lastFiredAt };
  const passed = initialLastFiredDay(plan.hour, plan.minute, now);
  return passed ? { ...plan, lastFiredDay: passed } : { ...plan, lastFiredDay: fired, lastFiredAt: before.lastFiredAt };
}

export function markFired(
  routines: Routine[],
  id: string,
  when: Date = new Date(),
): Routine[] {
  const today = todayStamp(when);
  return routines.map((r) =>
    r.id === id
      ? { ...r, ...(r.schedule.type === "once" && { enabled: false }),
        schedule: { ...r.schedule, lastFiredDay: today, lastFiredAt: when.getTime() } }
      : r,
  );
}

/** その曜日（0＝日〜6＝土）に動く予定か。interval は曜日を見ない。 */
export function runsOnDay(sc: RoutineSchedule, day: number): boolean {
  switch (sc.type) {
    case "weekdays":
      return day >= 1 && day <= 5;
    case "weekly":
      return (sc.days ?? []).includes(day);
    default:
      return true;
  }
}

/** 次に動く時刻（画面の「次は ○月○日 9:00」に使う）。7日先まで見て無ければ null。 */
export function nextRunAt(routine: Routine, now: Date = new Date()): Date | null {
  if (!routine.enabled) return null;
  const sc = routine.schedule;
  if (sc.type === "once") {
    const date = onceAt(sc.date, sc.hour, sc.minute);
    return date && sc.lastFiredAt === undefined ? new Date(Math.max(date.getTime(), now.getTime())) : null;
  }
  if (sc.type === "interval") {
    const every = (sc.everyHours ?? 0) * 60 * 60 * 1000;
    if (every <= 0) return null;
    const last = sc.lastFiredAt ?? routine.createdAt;
    return new Date(Math.max(now.getTime(), last + every));
  }
  // 今日の分をまだ動かしていなくて時刻を過ぎている＝次の確認（1分以内）で動く。表示もそれに合わせる
  if (shouldFire(routine, now)) return now;
  for (let add = 0; add <= 7; add++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add, sc.hour, sc.minute, 0, 0);
    if (!runsOnDay(sc, d.getDay())) continue;
    if (add === 0 && (sc.lastFiredDay === todayStamp(now) || d.getTime() < now.getTime())) continue;
    return d;
  }
  return null;
}

/** 見本（何もない画面に出す。押すと名前と指示が入った状態で開く。保存は本人）。 */
export interface RoutineTemplate {
  id: string;
  /** 名前の訳の鍵 */
  labelKey: string;
  /** 指示の訳の鍵 */
  promptKey: string;
  schedule: Pick<RoutineSchedule, "type" | "hour" | "minute" | "days" | "everyHours">;
}

export const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  { id: "morning-report", labelKey: "routines.tpl.morning.label", promptKey: "routines.tpl.morning.prompt", schedule: { type: "weekdays", hour: 9, minute: 0 } },
  { id: "weekly-review", labelKey: "routines.tpl.weekly.label", promptKey: "routines.tpl.weekly.prompt", schedule: { type: "weekly", hour: 17, minute: 0, days: [5] } },
  { id: "nightly-check", labelKey: "routines.tpl.nightly.label", promptKey: "routines.tpl.nightly.prompt", schedule: { type: "daily", hour: 22, minute: 0 } },
];

/** 受け取れると分かった時点で送信記録を確定する。保留のときは元の予定をそのまま残す。 */
export function fireDueRoutines(
  routines: Routine[],
  deliver: (prompt: string, target: RoutineTarget | undefined, marked: Routine[], item: Routine) => boolean,
  now = new Date(),
): Routine[] {
  let next = routines;
  for (const routine of routines) {
    if (!shouldFire(routine, now) || (routine.target !== undefined && !isRoutineTarget(routine.target))) continue;
    const marked = markFired(next, routine.id, now);
    if (deliver(routine.prompt, routine.target, marked, routine)) next = marked;
  }
  return next;
}
