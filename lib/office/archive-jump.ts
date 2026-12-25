/**
 * 設定の「対応済みの会話」から、会話の一覧の「対応済み」の束へ移る合図と、一覧が数えた件数。
 * 一覧と会話の画面は、設定を閉じたあとに開くことがあるので、合図は受け取り手ごとに待たせる。
 * list・search は1回だけ受け取る。shell は見出しへ移れるまで（finishArchive）一覧を出し続ける（窓の幅の測り直しや重ねた欄で閉じられることがある）。
 * 押してから数秒で済まなければ捨てる（あとで一覧が出たときに、勝手に束を開かない）。
 */
export const ARCHIVE_JUMP = "unicrew:archive-jump";
/** list＝束を開く／search＝一覧の絞り込みの文字を消す／shell＝しまった一覧を出す */
type Taker = "list" | "search" | "shell";
const WAIT_MS = 5000;
const pending = new Map<Taker, number>();
let count: number | null = null;
const watchers = new Set<() => void>();

export function requestArchive(now = Date.now()) {
  for (const who of ["list", "search", "shell"] as const) pending.set(who, now + WAIT_MS);
  window.dispatchEvent(new Event(ARCHIVE_JUMP));
}
/** 受け取らずに、待っている合図があるかだけを見る */
export function pendingArchive(who: Taker, now = Date.now()) {
  const until = pending.get(who);
  if (until === undefined) return false;
  if (until >= now) return true;
  pending.delete(who);
  return false;
}
export function takeArchiveRequest(who: Taker, now = Date.now()) {
  const waiting = pendingArchive(who, now);
  pending.delete(who);
  return waiting;
}
/** 見出しへ移れた。残りの合図を捨てる */
export function finishArchive() {
  pending.clear();
}
/** 一覧が数えた「対応済み」の件数。一覧が無い・探している途中は null（数えられない） */
export function reportArchived(n: number | null) {
  if (n === count) return;
  count = n;
  watchers.forEach((watch) => watch());
}
export const archivedCount = () => count;
export function onArchivedCount(watch: () => void) {
  watchers.add(watch);
  return () => { watchers.delete(watch); };
}
