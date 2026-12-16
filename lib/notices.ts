/**
 * アプリから出す知らせ（計画 4.13・T3 と同じ形）。
 *
 * - 見出し・本文・ボタン・×・積み重ね
 * - 時間で消える知らせは「見えていて、アプリが前にある間」だけ時間を数える（離席中に消えて見逃さない）
 * - 同じ key の知らせは増やさず1枚を書き換える（処理中→完了など）
 * - 画面ができる前に出た知らせは、ここに溜まって画面ができたら出る（NoticeHost が読む）
 *
 * 画面（DOM）には触らない。描くのは components/NoticeHost.tsx。
 */

export type NoticeKind = "info" | "success" | "warning" | "error";
export type DismissHow = "close" | "timeout" | "action" | "replaced";

export interface NoticeAction {
  label: string;
  run: () => void;
  /** 主ボタン（1枚に1つまで） */
  primary?: boolean;
  /** 押しても閉じない（押したあとに本文を書き換えるときなど） */
  keepOpen?: boolean;
}

export interface NoticeInput {
  kind?: NoticeKind;
  title?: string;
  body: string;
  actions?: NoticeAction[];
  /** null＝自動では消えない。省略時は種類ごとの既定 */
  timeoutMs?: number | null;
  /** 同じ key の知らせは書き換える */
  key?: string;
  /** 閉じたとき（×・時間切れ・ボタン）に呼ぶ */
  onDismiss?: (how: DismissHow) => void;
  /** お祝いの紙吹雪（動きを減らす設定のときは出さない＝描く側で判断） */
  celebrate?: boolean;
}

export interface Notice {
  id: string;
  kind: NoticeKind;
  title?: string;
  body: string;
  actions: NoticeAction[];
  key?: string;
  remainingMs: number | null;
  onDismiss?: (how: DismissHow) => void;
  celebrate: boolean;
  /** 書き換えるたびに増える（描く側が紙吹雪をやり直す目安） */
  rev: number;
}

/** 同時に見せる数。これを超えた分は前のが閉じるまで待つ（時間も数えない） */
export const MAX_VISIBLE = 4;

export function defaultTimeout(kind: NoticeKind): number | null {
  if (kind === "error") return 8_000;
  if (kind === "warning") return null;
  return 5_000;
}

let notices: Notice[] = [];
let seq = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function build(input: NoticeInput, id: string, rev: number): Notice {
  const kind = input.kind ?? "info";
  return {
    id,
    kind,
    title: input.title,
    body: input.body,
    actions: input.actions ?? [],
    key: input.key,
    remainingMs: input.timeoutMs === undefined ? defaultTimeout(kind) : input.timeoutMs,
    onDismiss: input.onDismiss,
    celebrate: input.celebrate ?? false,
    rev,
  };
}

/** 知らせを出す。同じ key があれば書き換えて、その id を返す */
export function notify(input: NoticeInput): string {
  if (input.key) {
    const i = notices.findIndex((n) => n.key === input.key);
    if (i >= 0) {
      const old = notices[i];
      notices = notices.slice();
      notices[i] = build(input, old.id, old.rev + 1);
      emit();
      return old.id;
    }
  }
  seq += 1;
  const id = `n${seq}`;
  notices = [...notices, build(input, id, 0)];
  emit();
  return id;
}

export function dismissNotice(id: string, how: DismissHow = "close"): void {
  const n = notices.find((x) => x.id === id);
  if (!n) return;
  notices = notices.filter((x) => x.id !== id);
  emit();
  try {
    n.onDismiss?.(how);
  } catch {
    /* 閉じたあとの処理の失敗で知らせの列を壊さない */
  }
}

/** ボタンを押した。keepOpen でなければ閉じる */
export function runNoticeAction(id: string, index: number): void {
  const n = notices.find((x) => x.id === id);
  const a = n?.actions[index];
  if (!n || !a) return;
  try {
    a.run();
  } finally {
    if (!a.keepOpen) dismissNotice(id, "action");
  }
}

export function getNotices(): readonly Notice[] {
  return notices;
}

export function visibleNotices(list: readonly Notice[] = notices): readonly Notice[] {
  return list.slice(0, MAX_VISIBLE);
}

export function subscribeNotices(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * 時間を進める。active（見えていてアプリが前にある）のときだけ、見えている知らせの残り時間を減らす。
 * 0 以下になったものを閉じる。
 */
export function tickNotices(elapsedMs: number, active: boolean): void {
  if (!active || elapsedMs <= 0) return;
  const shown = new Set(visibleNotices().map((n) => n.id));
  const expired: string[] = [];
  let changed = false;
  notices = notices.map((n) => {
    if (!shown.has(n.id) || n.remainingMs === null) return n;
    changed = true;
    const remainingMs = n.remainingMs - elapsedMs;
    if (remainingMs <= 0) expired.push(n.id);
    return { ...n, remainingMs };
  });
  if (changed) emit();
  for (const id of expired) dismissNotice(id, "timeout");
}

/** 試験用：全部消す */
export function resetNoticesForTest(): void {
  notices = [];
  seq = 0;
  listeners.clear();
}

// ── 一度だけのヒント（4.13 の 9）──────────────────────────────

const HINTS_KEY = "unicrew.hintsSeen";

type KV = Pick<Storage, "getItem" | "setItem">;

function readHints(store: KV): string[] {
  try {
    const v = JSON.parse(store.getItem(HINTS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function hintSeen(hint: string, store: KV): boolean {
  return readHints(store).includes(hint);
}

/** 出さずに「見た」とだけ記録する（変わる前を知らない人など） */
export function markHintSeen(hint: string, store: KV): void {
  const seen = readHints(store);
  if (seen.includes(hint)) return;
  try {
    store.setItem(HINTS_KEY, JSON.stringify([...seen, hint]));
  } catch {
    /* 記録できなくても困らない */
  }
}

/** まだ見ていないヒントだけ出す。出したら「見た」と記録する。出したら true */
export function notifyOnce(hint: string, input: NoticeInput, store: KV): boolean {
  const seen = readHints(store);
  if (seen.includes(hint)) return false;
  try {
    store.setItem(HINTS_KEY, JSON.stringify([...seen, hint]));
  } catch {
    // 記録できないなら、毎回出してしまうよりは出さない
    return false;
  }
  notify({ timeoutMs: null, ...input, key: input.key ?? `hint:${hint}` });
  return true;
}
