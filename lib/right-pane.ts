/** 右の表示枠の幅。ページ自体の表示幅や端末内の分割比とは別に覚える。 */
export type PaneKind = "side" | "review" | "web" | "preview" | "terminal";
export type PaneWidths = Partial<Record<PaneKind, number>>;

export function paneWidth(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 32768 ? value : undefined;
}

export function paneRange(kind: PaneKind, space: number, overlay: boolean) {
  // 重ねている間は本文が操作対象外。横並びでは本文と左右の余白を先に確保する。
  const min = kind === "side" ? 260 : kind === "preview" ? 380 : 320;
  const keep = kind === "preview" ? 160 : overlay ? 20 :
    kind === "terminal" ? 520 : kind === "side" ? 392 : 360;
  const max = Math.floor(space - keep);
  return max > min ? { min, max } : undefined;
}

export function clampPane(width: number, range: { min: number; max: number }) {
  return Math.min(range.max, Math.max(range.min, Math.round(width)));
}

export function paneKey(key: string, current: number, large: boolean, range: { min: number; max: number }) {
  const step = large ? 64 : 16;
  switch (key) {
    case "ArrowLeft": return clampPane(current + step, range);
    case "ArrowRight": return clampPane(current - step, range);
    case "Home": return range.min;
    case "End": return range.max;
    case "Enter": return null;
  }
}
