// T3 Code 64fe9a63 apps/web/src/rightPanelStore.ts の会話別の状態を、窓内の表示に合わせて変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

export type ChatWidth = "comfortable" | "wide" | "full";
export function chatWidth(value: unknown): ChatWidth {
  return value === "wide" || value === "full" ? value : "comfortable";
}

export type PanelVisibility = { inlineOpen: boolean; popoverOpen: boolean };
export type Panels = Record<string, PanelVisibility>;
/** 会話の右上には詳細のカードが最初から出る。資料の欄は、押したときに隣へ出す。 */
export const DEFAULT_PANEL: PanelVisibility = { inlineOpen: false, popoverOpen: false };
/** 関連スレッドを開いて会話を移っている間などは、移った先でも開いたまま始める。 */
export const OPENED_PANEL: PanelVisibility = { inlineOpen: true, popoverOpen: false };

export function panelFor(byThread: Panels, thread: string, opened = false) {
  return Object.hasOwn(byThread, thread) ? byThread[thread] : opened ? OPENED_PANEL : DEFAULT_PANEL;
}

export function updatePanel(byThread: Panels, thread: string, change: Partial<PanelVisibility>, opened = false): Panels {
  const current = panelFor(byThread, thread, opened);
  const next = { ...current, ...change };
  if (!opened && !next.inlineOpen && !next.popoverOpen) {
    if (!Object.hasOwn(byThread, thread)) return byThread;
    const copy = { ...byThread };
    delete copy[thread];
    return copy;
  }
  // 開いて始まった会話は、始め方の理由が無くなっても閉じないように、見えたとおりを残す。
  if ((!opened || Object.hasOwn(byThread, thread)) &&
      next.inlineOpen === current.inlineOpen && next.popoverOpen === current.popoverOpen) return byThread;
  return { ...byThread, [thread]: next };
}

export function chatLayout(width: number, rem: number, hideLeft: boolean, floatingLeft: boolean, panel: PanelVisibility, beside: boolean, web?: boolean, column?: ChatWidth) {
  // 左欄の右から画面の右端までを会話の領域とする。右欄を引いた残りに本文を寄せない。
  const leftFloats = width < 820;
  const left = leftFloats ? floatingLeft : !hideLeft;
  const space = width - (left && !leftFloats ? 256 : 0);
  // ページを開いたときは会話と並べる。通常の資料欄の開閉状態には触れない。
  // 最大まで広げる設定では余白がないので、右欄は呼び出したときだけ重ねる。
  const limit = column === "full" ? Infinity : column === "wide" ? 72 : 46;
  const room = !beside && space >= (web === undefined ? limit * rem + 2 * (280 + 16 + 16) : 56 * rem);
  const right = !beside && (web ?? (room ? panel.inlineOpen : panel.popoverOpen));
  return { left, leftFloats, room, right, overlay: right && !room };
}
