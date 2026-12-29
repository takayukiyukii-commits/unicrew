/** 押したボタンの下に出すカードの置き場所（px）。画面の幅や並びが変わっても、窓の外へはみ出さない。 */
export interface Box { left: number; top: number; right: number; bottom: number }

const WIDTH = 304;
/** 欄や窓の端との間 */
const EDGE = 12;
/** ボタンとの間 */
const GAP = 6;
/** 窓が低くても残す高さ。下が足りなければ、カードごと上へずらす */
const LEAST = 240;

/**
 * @param button 押したボタン
 * @param area   会話の欄。右端はここにそろえる（右に出しているページの欄や端末に重ねない）
 * @param view   窓の大きさ
 */
export function placeCard(button: Box, area: Box, view: { width: number; height: number }, inline = false) {
  const from = Math.max(0, area.left);
  const to = Math.min(view.width, area.right);
  const width = Math.max(0, Math.min(WIDTH, to - from - EDGE * 2));
  // 右端にそろえたときに、押したボタンより右へ離れるなら、ボタンの左端まで寄せる
  const rightAligned = to - EDGE - width;
  const left = Math.max(from + EDGE, inline ? rightAligned : Math.min(rightAligned, button.left));
  const top = Math.max(EDGE, Math.min(button.bottom + GAP, view.height - EDGE - LEAST));
  return { left, top, width, height: Math.max(0, view.height - EDGE - top) };
}
