"use client";

import { nanoid } from "nanoid";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { DEFAULT_TERMINAL_FONT_SIZE, loadTerminalFontSize, mirrorTerminalFontSize } from "./terminal-prefs";
import { normalizeModelId, type AppSettings, type Message, type Thread } from "./types";

const THREADS_KEY = "unicrew.threads.v2";
export const SETTINGS_KEY = "unicrew.settings.v2";
const LAST_WORKSPACE_KEY = "unicrew.lastWorkspace.v1";

// ---------- last workspace ----------
// 直近に開いたワークスペースを記憶し、新規スレッド作成時の既定値に使う。
// 既存スレッドの workspace は thread 自身に保存されるので、ここは「次に開く時の初期値」専用。

export function loadLastWorkspace(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(LAST_WORKSPACE_KEY);
  } catch {
    return null;
  }
}

export function saveLastWorkspace(path: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (path) localStorage.setItem(LAST_WORKSPACE_KEY, path);
    else localStorage.removeItem(LAST_WORKSPACE_KEY);
  } catch {
    /* noop */
  }
}

// ---------- threads ----------

export function loadThreads(): Thread[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(THREADS_KEY);
    if (!raw) return [];
    // 旧版の版数つきモデル名（claude-opus-4-7 等）を別名へ直す。types.ts の normalizeModelId 参照
    // 続きから始めない番号の記録（readSpent）は、こちらの読み込みでも見る（ファイルから読めない時の代わりの道でも、外すと決めた番号は使わない）
    return disownShared((JSON.parse(raw) as unknown[]).filter(isThread).map(normalizeThread), {}, readSpent());
  } catch {
    return [];
  }
}

/**
 * 保存に失敗したときの通知先（app 側が1回だけ差し込む）。
 * title があるのはファイル保存でその会話の保存に失敗したとき。
 */
let onSaveError: ((message: string, title?: string) => void) | null = null;
export function setThreadsSaveErrorHandler(fn: ((message: string, title?: string) => void) | null) {
  onSaveError = fn;
}
let lastSaveErrorAt = 0;

// ---------- 会話のファイル保存（Tauri）----------
// 2026-10-13：localStorage は上限（数MB）があり、使い続けると誰でもいつか保存できなくなる。
// 配布アプリ（Tauri）では、会話ごとにアプリ専用フォルダの threads/<id>.json へ保存する
// （src-tauri/src/thread_store.rs）。ブラウザ（開発・テスト）では従来どおり localStorage。
//
// 画面側は「変わった会話をすぐ Rust の順番待ちに渡す」だけで、書き残しを持たない。
// 書き込みと削除の順番・最新だけを書く・終了時の書き切りは Rust 側（thread_store.rs の Queue）。
// 失敗は Rust からイベント（unicrew://thread-save-error）で届き、次の変更でもう一度渡す。

/** ファイル保存が使える状態か（読み込みが成功してから true） */
let fileMode = false;
/** Rust に渡した最後の会話オブジェクト（React は変わっていない会話を同じ物のまま渡すので、同一なら渡さない） */
const savedObj = new Map<string, Thread>();
/**
 * ディスクにあるかもしれない会話 id（読み込んだ・書き込みを渡した）。削除の対象はここから決める。
 * savedObj と分ける：保存に失敗して savedObj から外れても、前回までのファイルは残っているため
 * （2026-10-13 監査：保存に失敗した会話を消しても削除が送られず、再起動で復活した）
 */
const known = new Set<string>();
/** 削除に失敗した id（次の保存でもう一度送る） */
const pendingDeletes = new Set<string>();
/** Suppress late draft writes while a confirmed deletion is being flushed. */
const deletedIds = new Set<string>();
/** 移行で取り込み済みの id（localStorage が残っていても二度取り込まない。消した会話の復活を防ぐ） */
const MIGRATED_KEY = "unicrew.threads.migratedIds.v1";
/** 失敗の案内に出す会話名 */
const titles = new Map<string, string>();
/** 起動時の読み込み（開発時の二重実行でも1回だけ＝2026-10-13 監査） */
let loadPromise: Promise<LoadThreadsResult> | null = null;
let revision = 0;
let posting = 0;
let localWriteFailed = false;

/** 更新前の確認中に新しい保存が始まった場合も、入れ替えを見送る。 */
export function checkThreadWrites() {
  const before = revision;
  return () => before === revision && posting === 0 && !localWriteFailed && !pendingDeletes.size &&
    (!fileMode || Array.from(known).every(id => savedObj.has(id)));
}

/** 入れ替えを本人が選んだときだけ、失敗した会話を最新の一覧から1回書き直す。 */
export async function prepareThreadUpdate() {
  const saved = checkThreadWrites();
  if (saved() || !fileMode || !loadPromise || posting !== 0) return saved;
  const before = revision;
  const { threads } = await loadPromise;
  if (before !== revision || posting !== 0) return saved;
  await Promise.all(saveThreadFiles(threads));
  return saved;
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type Listen = (event: string, cb: (e: { payload: unknown }) => void) => Promise<unknown>;
let invokeImpl: Invoke | null = null;
let listenImpl: Listen | null = null;
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!invokeImpl) invokeImpl = (await import("@tauri-apps/api/core")).invoke as Invoke;
  return invokeImpl<T>(cmd, args);
}
async function listen(event: string, cb: (e: { payload: unknown }) => void) {
  if (!listenImpl) listenImpl = (await import("@tauri-apps/api/event")).listen as unknown as Listen;
  return listenImpl(event, cb);
}

export interface LoadThreadsResult {
  threads: Thread[];
  /** localStorage からファイルへ移した会話の数（今回の起動で移したときだけ） */
  migrated: number;
  /** 壊れていて読めなかったファイル名 */
  broken: string[];
  /** 前回の終了の間際に保存できなかった会話（Rust が記録して、今回の起動で渡す） */
  exitErrors: Array<{ id: string; message: string }>;
}

/** 内容から短い印を作る（（復元）の id がぶつからないように・FNV-1a 32bit） */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

function readMigratedIds(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(MIGRATED_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/**
 * 内容から作る、ぶつからない印（SHA-256）。違う内容に同じ印が付くと困る所（個別の指示・控えた結論の照合）に使う。
 * 文字は UTF-16 の並びのまま数える（壊れた文字どうしを、同じ内容に数えない）。
 */
export function digest(s: string): string {
  const bytes = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    bytes[i * 2] = c >> 8;
    bytes[i * 2 + 1] = c & 0xff;
  }
  return bytesToHex(sha256(bytes));
}

/**
 * 会話の封。この版は、会話を保存するたびに、その時の会話の形（最後に変えた時刻・発言の数・最後の発言の番号）を一緒に書く。
 * 封を知らない版（0.10.0）が会話を動かす（依頼を送る・キャラクターを替える）と、形だけが変わって、封と合わなくなる。
 */
const sealOf = (t: Omit<Thread, "sealed">) => `${t.updatedAt ?? 0}:${t.messages.length}:${t.messages[t.messages.length - 1]?.id ?? ""}`;

/** CLI の続きの番号を持つ AI と、画面で使う番号の置き場。 */
const RESUME_KEYS = [["codex", "codexSessionId"], ["claude", "claudeSessionId"]] as const;

/**
 * 保存する形（封を付ける）。
 * CLI の続きの番号は、封を知らない版（0.10.0）が読む置き場（codexSessionId・claudeSessionId）には書かない。持ち主の控え（resumeFor）の中にだけ残す。
 * 0.10.0 が読める所に番号があると、0.10.0 が写した会話（「（復元）」）から同じ CLI の会話を進められ、写しを消したあとは、その跡がどこにも残らない。
 * 番号を消した席の控え（番号と合わない控え）は書かない。読み込む時に、消した番号が戻らないようにする。
 */
export const stored = (t: Thread) => {
  const marks = Object.fromEntries(RESUME_KEYS.flatMap(([owner, key]) => {
    const mark = t.resumeFor?.[owner];
    return mark && t[key] && mark.id === t[key] ? [[owner, mark]] : [];
  }));
  return JSON.stringify({ ...t, codexSessionId: undefined, claudeSessionId: undefined,
    resumeFor: Object.keys(marks).length > 0 ? marks : undefined, sealed: sealOf(t) });
};

/**
 * 読み込んだ会話を整える。封が合わない会話（封を知らない版が動かした・この版より前に保存した）は、この版の知らない所で
 * CLI の会話や控えた結論が使われたかもしれない。CLI の続きの番号の持ち主の控えと、結論の並びの印を外す
 * （続きからは始めず、新しく始める。控えた結論は、宛先を確かめられないものとして添えない）。封は、画面の側では持たない。
 * 席の番号も、全部の枠で1つ進める。封を知らない版は、人を外して入れ直しても席の番号を進めない。保存してある発言の席の番号が、
 * いまその枠にいる人のものとは限らないので、前の発言を、いまの席の人の発言には数えない（会議の「議論を続ける」は、次の依頼から）。
 * 封の合う会話は、持ち主の控えの中にだけ保存してある CLI の続きの番号（stored）を、画面で使う置き場へ戻す。戻すのは、この会話の控えだけ
 * （前の版が写した会話は、元の会話の控えを持ったままのことがある。その番号は、写しのものではない）。
 */
function normalizeThread(found: Thread): Thread {
  return opened(found).thread;
}

/**
 * normalizeThread の中身。plain＝封が合わない会話の、席の番号を進める前の形（封の合う会話は thread と同じ物）。
 * 取り込み済みの記録と「（復元）」の番号に使う印は、plain から作る。席の番号を進めた形から作ると、前の版が残した記録・前の版が作った「（復元）」と
 * 印が合わなくなり、消した会話が戻る・同じ内容の「（復元）」がもう1つ増える。
 */
function opened(found: Thread): { thread: Thread; plain: Thread } {
  const { sealed, ...t } = { ...found, model: normalizeModelId(found.model) };
  if (sealed === sealOf(t)) {
    const ids = Object.fromEntries(RESUME_KEYS.flatMap(([owner, key]) => {
      const mark = t.resumeFor?.[owner];
      return mark?.id && mark.in === t.id ? [[key, mark.id]] : [];
    }));
    const thread = Object.keys(ids).length > 0 ? { ...t, ...ids } : t;
    return { thread, plain: thread };
  }
  const plain: Thread = { ...t };
  delete plain.resumeFor;
  delete plain.pendingSideMark;
  // 枠の番号：いまの参加者・単独と2人並びの決まった名前・席の番号を持つ枠・発言に残っている枠
  const slots = new Set<string>(["single", "claude", "codex", ...Object.keys(t.seats ?? {}), ...(t.participants ?? []).map((p) => p.id),
    ...(t.moderator ? [t.moderator.id] : []), ...t.messages.flatMap((m) => m.participantSlotId ? [m.participantSlotId] : [])]);
  return { thread: { ...plain, seats: Object.fromEntries([...slots].map((id) => [id, (t.seats?.[id] ?? 0) + 1])) }, plain };
}

/**
 * 同じ CLI の続きの番号を2つ以上の会話が持っていたら、どの会話でも続きからは始めない（持ち主の控えを外す）。
 * この版は、会話を写す時に番号を持たせない。同じ番号が2つあるのは、前の版が写した会話（「（復元）」など）がある時で、
 * どの会話が CLI の会話を進めたかを確かめられない。
 * lent＝この読み込みで、写しを作る時に外した番号（写しは番号を持たないが、写す前の会話は同じ番号を持っていた）。持っている会話が1つあるものとして数える。
 * spent＝前の読み込みまでに、外すと決めて記録した番号（「codex:番号」の形。readSpent）。持っている会話が1つでも外す。
 * 変えなかった会話は、渡された物をそのまま返す（呼ぶ側が、変わった会話だけを保存し直す）。
 */
export function disownShared(threads: Thread[], lent: Partial<Record<"codexSessionId" | "claudeSessionId", ReadonlySet<string>>> = {},
  spent: ReadonlySet<string> = new Set()): Thread[] {
  let out = threads;
  for (const [owner, key] of RESUME_KEYS) {
    const holders = new Map<string, number>();
    for (const id of lent[key] ?? []) holders.set(id, 1);
    for (const t of threads) {
      const id = t[key];
      if (id) holders.set(id, (holders.get(id) ?? 0) + 1);
    }
    out = out.map((t) => {
      const id = t[key];
      return id && ((holders.get(id) ?? 0) > 1 || spent.has(`${owner}:${id}`)) && t.resumeFor?.[owner] ? { ...t, resumeFor: { ...t.resumeFor, [owner]: undefined } } : t;
    });
  }
  return out;
}

/**
 * どの会話でも続きから始めない CLI の番号の記録（「codex:番号」「claude:番号」の並び。localStorage）。
 * 同じ番号を2つ以上の会話が持っていた時、控えを外した形を会話のファイルに書き直す（doLoad）。保存する形は番号を残さないので、
 * 一部の会話だけ書けた（ほかは書けなかった・途中で終了した）あとの読み込みでは、書けなかった会話が「番号を持つただ1つの会話」に見える。
 * そこで、外すと決めた番号は、ファイルを書く前にここへ記録し、読み込むたびに、記録にある番号の控えを外す（書けるまで、毎回外して書き直す）。
 * 記録は消さない（増えるのは、同じ番号を持つ会話が見つかった時だけ）。
 */
const SPENT_KEY = "unicrew.threads.spentResume.v1";

function readSpent(): Set<string> {
  try {
    const found: unknown = JSON.parse(localStorage.getItem(SPENT_KEY) ?? "[]");
    return new Set(Array.isArray(found) ? found.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** 記録できたか。 */
function writeSpent(spent: ReadonlySet<string>): boolean {
  try {
    localStorage.setItem(SPENT_KEY, JSON.stringify([...spent]));
    return true;
  } catch {
    return false;
  }
}

function isThread(value: unknown): value is Thread {
  if (!value || typeof value !== "object") return false;
  const thread = value as Thread;
  return typeof thread.id === "string" && typeof thread.title === "string" && Array.isArray(thread.messages)
    && thread.messages.every((message) => message && typeof message.id === "string" && typeof message.content === "string");
}

/**
 * 会話を読み込む（何度呼んでも読み込みは1回）。配布アプリではファイルから読み、
 * localStorage に古い保存が残っていればファイルへ移す。
 */
export function loadThreadsAsync(isTauriEnv: boolean): Promise<LoadThreadsResult> {
  if (!loadPromise) {
    revision++;
    posting++;
    loadPromise = doLoad(isTauriEnv).catch((error) => { loadPromise = null; throw error; })
      .finally(() => { posting--; });
  }
  return loadPromise;
}

/**
 * 移行は「何も上書きしない」（2026-10-13 監査）：
 *  - ファイルに無い会話 → ファイルへ書く
 *  - ファイルと同じ内容 → 何もしない
 *  - ファイルと内容が違う → ファイルはそのまま、localStorage 側を「（復元）」付きの別の会話として足す
 *    （更新日時は保存内容の世代ではないので、どちらが新しいかを断定しない）
 * 全部書けて、元の保存の控え（threads-backup/）も書けて、しかも控えを取ってから localStorage が
 * 変わっていないときだけ localStorage を消す。1つでも欠けたら残す（次回また照合する）。
 */
async function doLoad(isTauriEnv: boolean): Promise<LoadThreadsResult> {
  if (!isTauriEnv) return { threads: loadThreads(), migrated: 0, broken: [], exitErrors: [] };
  const loaded = await invoke<{
    threads: string[];
    broken: string[];
    exit_errors?: Array<{ id: string; message: string }>;
  }>("threads_load_all");
  const byId = new Map<string, Thread>();
  const saved = new Set<string>(); // ファイルにあると確かめられた会話
  const broken = [...loaded.broken];
  // JSON として読めなかったファイルがあると、どのファイル名の会話かが分からない。そのときは古い保存をどの番号にも書かない
  let unknownFile = false;
  // 読めなかったファイルの番号。同じ番号の古い保存で上書きしない（ファイルに残った発言を失わないため）
  const unreadable = new Set(loaded.broken.map((name) => name.replace(/\.json$/, "")));
  for (const text of loaded.threads) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
      if (!isThread(parsed)) throw new Error("Unreadable conversation");
      const t = normalizeThread(parsed);
      if (t?.id) {
        byId.set(t.id, t);
        saved.add(t.id);
      }
    } catch {
      broken.push("(JSON)");
      unknownFile = true;
      const id = parsed && typeof parsed === "object" ? (parsed as { id?: unknown }).id : undefined;
      if (typeof id === "string" && id) unreadable.add(id);
    }
  }
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(THREADS_KEY);
  } catch {
    raw = null;
  }
  let migrated = 0;
  let migrationOk = true;
  // 写しを作る時に外した CLI の続きの番号（同じ番号を、元の会話がまだ持っている）
  const lent = { codexSessionId: new Set<string>(), claudeSessionId: new Set<string>() };
  // どの会話でも続きから始めない番号の記録（前の読み込みまでの分）。この読み込みで外すと決めた番号を足していく
  const spent = readSpent();
  if (raw) {
    let legacy: Thread[] = [];
    // 会話ごとの、中身の印（席の番号を進める前の形から作る。opened の説明）
    const marks = new Map<Thread, string>();
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error("Unreadable conversation list");
      for (const entry of parsed) {
        if (isThread(entry)) {
          const { thread, plain } = opened(entry);
          legacy.push(thread);
          marks.set(thread, shortHash(JSON.stringify(plain)));
        } else { broken.push(THREADS_KEY); migrationOk = false; }
      }
    } catch {
      migrationOk = false; // 読めない保存は消さない
      broken.push(THREADS_KEY);
    }
    // 取り込み済みの記録は「id:中身の印」。中身が変わった会話（別の起動が代替で localStorage に
    // 保存した等）は取り込み済みとみなさない（2026-10-13 監査：id だけだと新しい内容を見落とした）
    const done = readMigratedIds();
    for (const t of legacy) {
      if (!t?.id) continue;
      const legacyJson = JSON.stringify(t);
      const mark = marks.get(t) ?? shortHash(legacyJson);
      const doneKey = `${t.id}:${mark}`;
      // 前回までに同じ中身を取り込み済み（その後に消した会話を、残っていた localStorage から復活させない）
      if (done.has(doneKey)) continue;
      const have = byId.get(t.id);
      let target = t;
      // 外す番号を記録できたか（記録できなかった会話は、取り込み済みにしない。次の読み込みでもう一度数える）
      let noted = true;
      if (have || unknownFile || unreadable.has(t.id)) {
        if (have && JSON.stringify(have) === legacyJson) {
          done.add(doneKey);
          continue;
        }
        // 内容から作る id（同じ内容なら同じ id＝増えない／別の内容とはぶつからない）
        let restoredId = `${t.id}-r${mark}`;
        const prior = byId.get(restoredId);
        // （復元）は別の会話。元の会話の CLI の続きの番号は持たせない（持たせると、画面に無いやり取りを持った CLI の会話の続きから始まる）
        // 前の版が作った（復元）は番号を持ったまま。番号を除いて比べる（同じ内容の（復元）を、もう1つ増やさない）
        const bare = (x: Thread): Thread => ({ ...x, claudeSessionId: undefined, codexSessionId: undefined, resumeFor: undefined });
        const copy = bare(t);
        // 写す前の会話が持っていた番号は、同じ番号を持つ別の会話（元の会話）があった印。その番号は、どの会話でも続きから始めない（下の disownShared）
        // 番号は、写しを書く前・元の保存（localStorage）を消す前に、外す番号の記録にも足す。元の会話の控えを外した形を書けなかった時に、
        // 写しの取り込みだけが済んで、次の読み込みで元の会話の控えがまた使える、を防ぐ。記録できなければ、この会話は取り込み済みにしない（次回また数える）
        for (const [owner, key] of RESUME_KEYS) {
          const id = t[key];
          if (!id) continue;
          lent[key].add(id);
          if (!spent.has(`${owner}:${id}`)) {
            spent.add(`${owner}:${id}`);
            noted = writeSpent(spent) && noted;
          }
        }
        if (!noted) migrationOk = false;
        if (prior && JSON.stringify(bare({ ...prior, id: t.id, title: t.title })) === JSON.stringify(copy)) {
          if (noted) done.add(doneKey);
          continue;
        }
        // 同じ番号の（復元）が読めなかった・どのファイルか分からないときも、別の番号にする（上書きしない）
        if (prior || unknownFile || unreadable.has(restoredId)) {
          // 時刻を足した番号も、読めた会話・読めなかったファイルと重ならない物になるまで進める
          const base = `${restoredId}-${Date.now().toString(36)}`;
          restoredId = base;
          for (let n = 2; byId.has(restoredId) || unreadable.has(restoredId); n++) restoredId = `${base}-${n}`;
        }
        target = { ...copy, id: restoredId, title: `${t.title}（復元）` };
      }
      byId.set(target.id, target); // 書けなくても画面には出す（次の変更でもう一度書く）
      try {
        await invoke("thread_write_now", { id: target.id, json: stored(target) });
        saved.add(target.id);
        if (noted) done.add(doneKey);
        migrated++;
      } catch {
        migrationOk = false;
      }
    }
    try {
      localStorage.setItem(MIGRATED_KEY, JSON.stringify([...done]));
    } catch {
      /* 記録できなくても、次回は内容で照合する（同じ内容は増えない） */
    }
    if (migrationOk) {
      try {
        await invoke("threads_backup_legacy", { json: raw });
        // 控えを取ってから localStorage が変わっていなければ消す（変わっていたら次回また照合）
        if (localStorage.getItem(THREADS_KEY) === raw) {
          localStorage.removeItem(THREADS_KEY);
          localStorage.removeItem(MIGRATED_KEY);
        }
      } catch {
        /* 控えを書けない・消せないときは localStorage を残す */
      }
    }
  }
  const all = [...byId.values()];
  const settled = disownShared(all, lent, spent);
  // この読み込みで外した番号を、会話のファイルを書き直す前に記録する（一部だけ書けても、次の読み込みで残りを外す）
  let grew = false;
  for (let i = 0; i < all.length; i++) {
    if (settled[i] === all[i]) continue;
    for (const [owner, key] of RESUME_KEYS) {
      const id = all[i][key];
      if (id && all[i].resumeFor?.[owner] && !settled[i].resumeFor?.[owner] && !spent.has(`${owner}:${id}`)) {
        spent.add(`${owner}:${id}`);
        grew = true;
      }
    }
  }
  if (grew) writeSpent(spent); // 記録できなくても、下の書き直しは進める（両方とも失敗した時だけ、次の読み込みで番号が残る）
  // 同じ番号を持つ会話があって控えを外した会話は、外した形をすぐ保存する。
  // 保存しないと、写しのほうを消した・写しの取り込みが済んだあとの読み込みで、元の会話の控えがまた使える形に戻る
  const unsynced = new Set<string>();
  for (let i = 0; i < all.length; i++) {
    const t = settled[i];
    if (t === all[i] || !saved.has(t.id)) continue;
    try {
      await invoke("thread_write_now", { id: t.id, json: stored(t) });
    } catch {
      unsynced.add(t.id); // 書けなかった会話は次の保存で渡す
    }
  }
  const threads = settled.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  savedObj.clear();
  titles.clear();
  known.clear();
  pendingDeletes.clear();
  for (const t of threads) {
    titles.set(t.id, t.title);
    if (saved.has(t.id)) {
      if (!unsynced.has(t.id)) savedObj.set(t.id, t); // 書けていない会話は次の保存で渡す
      known.add(t.id);
    }
  }
  await listen(SAVE_ERROR_EVENT, (e) => {
    const p = e.payload as { id?: string; message?: string; op?: string };
    if (!p?.id) return;
    if (p.op === "delete") pendingDeletes.add(p.id); // 次の保存でもう一度消す
    else savedObj.delete(p.id); // 次の変更でもう一度渡す（known には残す＝消すときは消す）
    reportSaveError(p.message ?? "", titles.get(p.id) ?? p.id);
  });
  fileMode = true;
  return { threads, migrated, broken, exitErrors: loaded.exit_errors ?? [] };
}

const SAVE_ERROR_EVENT = "unicrew://thread-save-error";

function reportSaveError(message: string, title?: string) {
  const now = Date.now();
  if (onSaveError && now - lastSaveErrorAt > 30_000) {
    lastSaveErrorAt = now;
    onSaveError(message, title);
  }
}

function saveThreadFiles(threads: Thread[]) {
  const seen = new Set<string>();
  const requests: Promise<unknown>[] = [];
  for (const t of threads) {
    if (deletedIds.has(t.id)) continue;
    seen.add(t.id);
    titles.set(t.id, t.title);
    pendingDeletes.delete(t.id); // 一覧に戻った会話は消さない
    if (savedObj.get(t.id) === t) continue;
    savedObj.set(t.id, t);
    known.add(t.id);
    posting++;
    requests.push(invoke("thread_write", { id: t.id, json: stored(t) }).catch((e) => {
      if (savedObj.get(t.id) === t) savedObj.delete(t.id);
      reportSaveError(e instanceof Error ? e.message : String(e), t.title);
    }).finally(() => { posting--; }));
  }
  const toDelete = new Set<string>(pendingDeletes);
  for (const id of known) if (!seen.has(id)) toDelete.add(id);
  for (const id of toDelete) {
    known.delete(id);
    savedObj.delete(id);
    pendingDeletes.delete(id);
    posting++;
    requests.push(invoke("thread_delete", { id }).catch((e) => {
      pendingDeletes.add(id);
      reportSaveError(e instanceof Error ? e.message : String(e), titles.get(id) ?? id);
    }).finally(() => { posting--; }));
  }
  return requests;
}

/** Delete only the confirmed conversation; keep other threads, worktrees and checkpoints. */
export async function deletePastThread(id: string): Promise<void> {
  const loaded = loadPromise ? await loadPromise : null;
  const original = loaded?.threads.find((thread) => thread.id === id);
  if (!fileMode && !original) throw new Error("削除する会話の保存先を確認できませんでした。アプリを開き直してください。");
  deletedIds.add(id);
  revision++;
  posting++;
  try {
    if (fileMode) {
      await invoke("thread_delete", { id });
      await invoke("threads_flush", { id });
      const result = await invoke<{ threads: string[]; broken: string[] }>("threads_load_all");
      if (result.broken.includes(`${id}.json`) || result.threads.some((json) => {
        try { return (JSON.parse(json) as { id?: string }).id === id; } catch { return true; }
      })) throw new Error("会話を削除できませんでした。保存先を確認して、もう一度お試しください。");
    } else {
      const entries: unknown = JSON.parse(localStorage.getItem(THREADS_KEY) ?? "[]");
      if (!Array.isArray(entries)) throw new Error("保存内容を読み取れませんでした。アプリを開き直してください。");
      const changed = entries.some((entry) => isThread(entry) && entry.id === id
        && JSON.stringify(normalizeThread(entry)) !== JSON.stringify(original));
      if (changed) throw new Error("読み込み後に内容が変わったため消していません。アプリを開き直して確認してください。");
      localStorage.setItem(THREADS_KEY, JSON.stringify(entries.filter((entry) => !isThread(entry) || entry.id !== id)));
    }
    known.delete(id);
    savedObj.delete(id);
    pendingDeletes.delete(id);
    if (loadPromise) loadPromise = loadPromise.then((result) => ({ ...result, threads: result.threads.filter((thread) => thread.id !== id) }));
  } catch (error) {
    deletedIds.delete(id);
    throw error;
  } finally { posting--; }
}

/** 読み込んだ会話に、読み込み中に画面で作られた会話（id が重ならないもの）を足す */
export function mergeLoadedThreads(loaded: Thread[], current: Thread[]): Thread[] {
  const ids = new Set(loaded.map((t) => t.id));
  const extra = current.filter((t) => !ids.has(t.id));
  return extra.length > 0 ? [...extra, ...loaded] : loaded;
}

/** テスト用：ファイル保存の状態を初期化する */
export function __resetThreadStoreForTest(fakeInvoke: Invoke | null, fakeListen: Listen | null = null) {
  fileMode = false;
  revision++;
  posting = 0;
  localWriteFailed = false;
  savedObj.clear();
  titles.clear();
  known.clear();
  pendingDeletes.clear();
  deletedIds.clear();
  loadPromise = null;
  invokeImpl = fakeInvoke;
  listenImpl = fakeListen;
  lastSaveErrorAt = 0;
}

export function saveThreads(threads: Thread[]) {
  if (typeof window === "undefined") return;
  revision++;
  threads = threads.filter((thread) => !deletedIds.has(thread.id));
  if (loadPromise) loadPromise = loadPromise.then((result) => ({ ...result, threads }));
  if (fileMode) {
    saveThreadFiles(threads);
    return;
  }
  try {
    localStorage.setItem(THREADS_KEY, `[${threads.map(stored).join(",")}]`);
    // localStorage に新しく書いた内容は、次の起動で改めて照合させる（取り込み済みの記録を無効にする）
    localStorage.removeItem(MIGRATED_KEY);
    localWriteFailed = false;
  } catch (e) {
    localWriteFailed = true;
    // 🚨 2026-09-04 監査（横断の回）: v0.4.0 で送信のたびに Message.checkpoint と
    //    Thread.turnBase が増える。quota を超えると setItem が投げ、保存効果から例外が漏れて
    //    「次に起動したら会話も復元点も巻き戻っていた」に見える。握りつぶさず知らせる。
    reportSaveError(e instanceof Error ? e.message : String(e));
  }
}

export function createThread(opts: {
  characterId?: string;
  splitCharacterIds?: { claude: string; codex: string };
  workspace?: string | null;
  splitMode?: boolean;
  conferenceMode?: boolean;
  conferenceMaxRounds?: number;
}): Thread {
  // 前の版の会話と同じ形で作る（試験と取り込み用）。キャラクター・人格は使わない。
  return {
    id: nanoid(10),
    title: "新しい会話",
    characterId: opts.characterId || "tmpl-claude-normal",
    splitCharacterIds: opts.splitCharacterIds,
    model: normalizeModelId(undefined),
    workspace: opts.workspace ?? null,
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    splitMode: opts.splitMode ?? false,
    conferenceMode: opts.conferenceMode ?? false,
    conferenceMaxRounds: opts.conferenceMaxRounds ?? 3,
  };
}

export function appendMessage(thread: Thread, message: Message): Thread {
  const updated: Thread = {
    ...thread,
    messages: [...thread.messages, message],
    updatedAt: Date.now(),
  };
  if (!thread.titleEdited && thread.title === "新しい会話" && message.role === "user") {
    // 名前は、利用者が自分で書いた文から付ける。依頼に自動で添えた引用（ほかのペインの会話・控えた結論）は本文の先頭に入るので、
    // 本文から付けると、引用の中身が名前になる。名前は、他ペインの参照で、引用を受け取っていない別の AI にも渡る
    updated.title = makeThreadTitleFromPrompt(message.own ?? message.content);
  }
  return updated;
}

export function makeThreadTitleFromPrompt(prompt: string): string {
  const cleaned = prompt
    .replace(/\[添付画像:[^\]]+\]/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "画像について相談";

  const firstSentence =
    cleaned.match(/^(.{1,40}?[。！？!?]|.{1,40})/)?.[1]?.trim() ?? cleaned;
  return firstSentence.length > 24
    ? `${firstSentence.slice(0, 24)}…`
    : firstSentence;
}

// ---------- settings ----------

const DEFAULTS: AppSettings = {
  authMode: "subscription",
  showActivity: false,
  advancedMode: false,
  beginnerMode: true,
};

// 以前の設定を一括で書き換えず、読み書きの境界で AI の人物設定だけを除く。
// 前のチャットの defaultCharacterId は使わないが、本人の保存は消さない。
function activeSettings(value: AppSettings): AppSettings {
  const active = { ...value } as AppSettings & Record<string, unknown>;
  for (const key of ["characterId", "characters", "splitCharacterIds", "personality",
    "personalityId", "defaultPersonalityId", "persona", "tone", "rolePrompt", "systemPrompt"]) delete active[key];
  return active;
}

export function loadSettings(): AppSettings {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const merged = { ...DEFAULTS, ...(raw ? JSON.parse(raw) as Partial<AppSettings> : {}) };
    // 以前の大きさがあるときだけ引き継ぐ。設定を戻した場合は明示した13pxを優先する。
    if (merged.terminalSize === undefined) {
      const old = loadTerminalFontSize();
      if (old !== DEFAULT_TERMINAL_FONT_SIZE) merged.terminalSize = old;
    }
    return activeSettings(merged);
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(settings: AppSettings) {
  if (typeof window === "undefined") return;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(activeSettings(settings)));
  mirrorTerminalFontSize(settings.terminalSize);
}
