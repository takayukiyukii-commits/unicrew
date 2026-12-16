/**
 * GitHub にスターのお願い（計画 4.13 の 1・T3 と同じ条件）。
 *
 * - AI に送った回数が5回を超えた（6回目以降）
 * - 1回の起動で1回だけ
 * - 30秒手を止めていて、アプリが前にあるとき
 * - 「スターを付ける」か「閉じる」を押したら二度と出さない（UNICREW は GitHub にログインしていないので、
 *   スター済みかは見られない＝押したことを記録する）
 * - 押さなくても使える（お願いで止めない）
 */

export const STAR_REPO_URL = "https://github.com/takayukiyukii-commits/unicrew";
export const SEND_COUNT_KEY = "unicrew.sendCount";
export const STAR_DONE_KEY = "unicrew.starPrompt.done";
export const STAR_MIN_SENDS = 6;
export const STAR_IDLE_MS = 30_000;

type KV = Pick<Storage, "getItem" | "setItem">;

export function readSendCount(store: KV): number {
  const n = Number(store.getItem(SEND_COUNT_KEY) ?? "0");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 送った回数を1つ増やす（上限で止める＝数字が大きくなりすぎない） */
export function bumpSendCount(store: KV): number {
  const next = Math.min(readSendCount(store) + 1, 1_000_000);
  try {
    store.setItem(SEND_COUNT_KEY, String(next));
  } catch {
    /* 数えられなくても使うのに困らない */
  }
  return next;
}

export function starDone(store: KV): boolean {
  return store.getItem(STAR_DONE_KEY) === "1";
}

export function markStarDone(store: KV): void {
  try {
    store.setItem(STAR_DONE_KEY, "1");
  } catch {
    /* 記録できないときは、この起動の間だけ出さない（shownThisLaunch で止まる） */
  }
}

export interface StarCheck {
  sendCount: number;
  done: boolean;
  shownThisLaunch: boolean;
  idleMs: number;
  /** 画面が見えていてアプリが前にある */
  active: boolean;
}

export function shouldOfferStar(c: StarCheck): boolean {
  return (
    !c.done &&
    !c.shownThisLaunch &&
    c.sendCount >= STAR_MIN_SENDS &&
    c.idleMs >= STAR_IDLE_MS &&
    c.active
  );
}
