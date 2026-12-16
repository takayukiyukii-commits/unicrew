// 道具の画面は自分の高さを変えられるので、会話の中のほかのボタンを、本人が押す瞬間に指の下へ動かせる（追補636）。
// 動いた直後に押されたものは、本人が選んだものとして扱わない。返事を待っている間は、画面の高さも変えない。
export const MOVED_MS = 600;

let screens = 0;
let closedAt = -Infinity;
/** 道具の画面が開いている（か、いま閉じたばかり）。画面が無いときは、ふだんのボタンを待たせない。 */
export const screensNear = () => screens > 0 || performance.now() - closedAt < MOVED_MS;
export function screenOpened(): () => void {
  let open = true;
  screens += 1;
  return () => {
    if (!open) return;
    open = false;
    screens -= 1;
    closedAt = performance.now();
  };
}

const waiting = new Set<object>();
const resume = new Set<() => void>();
export const heightsHeld = () => waiting.size > 0;
/** 本人の返事を待っている間、開いている画面すべての高さを止める。 */
export function holdHeights(): () => void {
  const own = {};
  waiting.add(own);
  return () => { if (waiting.delete(own) && !waiting.size) for (const go of [...resume]) go(); };
}
export function onHeightsFree(go: () => void): () => void {
  resume.add(go);
  return () => { resume.delete(go); };
}
