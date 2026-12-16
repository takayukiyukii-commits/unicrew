// T3 Code 64fe9a63 の apps/web/src/components/chat/timelineScrollTarget.ts、
// timelineViewport.ts、timelineScrollAnchoring.ts より。仮想リストに依存しない部分を使用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

export function isHorizontalWheel(
  deltaY: number,
  wheel?: Pick<WheelEvent, "deltaX" | "shiftKey">,
): boolean {
  // 横へ払ったときのわずかな縦揺れや、Shift を押しての横移動は除く。
  return Boolean(wheel?.shiftKey || Math.abs(wheel?.deltaX ?? 0) > Math.abs(deltaY));
}

export function isTimelineScrollTarget(
  target: EventTarget | null,
  timeline: HTMLElement,
  deltaY: number,
  wheel?: Pick<WheelEvent, "deltaX" | "shiftKey">,
): boolean {
  if (!(target instanceof Element) || !timeline.contains(target) || deltaY === 0) return false;
  if (isHorizontalWheel(deltaY, wheel)) return false;

  for (
    let element: Element | null = target;
    element && element !== timeline;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element);
    if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;

    const canScroll =
      deltaY < 0
        ? element.scrollTop > 0
        : element.scrollTop < element.scrollHeight - element.clientHeight;
    if (
      canScroll ||
      style.overscrollBehaviorY === "contain" ||
      style.overscrollBehaviorY === "none"
    ) {
      return false;
    }
  }
  return true;
}

// 入れ子の画面やタッチの操作で、親にスクロールだけが届く場合にも対応する。
export function createUpwardScrollDetector(initial: { top: number; height: number }) {
  let baseline = initial;
  return (next: { top: number; height: number; programmatic?: boolean }) => {
    if (next.programmatic || next.height < baseline.height || next.top > baseline.top) {
      baseline = next;
      return false;
    }
    if (next.top < baseline.top - 1) {
      baseline = next;
      return true;
    }
    // 1回で1ピクセルに届かないゆっくりした動きも足し合わせる。
    baseline = { top: baseline.top, height: next.height };
    return false;
  };
}

export type TimelineFollow =
  | { readonly mode: "following" }
  | { readonly mode: "released"; readonly atEnd: boolean };

export type TimelineFollowEvent =
  | { readonly type: "navigated" }
  | { readonly type: "followEnd" }
  | { readonly type: "reachedEnd" }
  | { readonly type: "leftEnd" };

export const FOLLOWING: TimelineFollow = { mode: "following" };

export function initialTimelineFollow(followEnd: boolean): TimelineFollow {
  return followEnd ? FOLLOWING : { mode: "released", atEnd: false };
}

export function transitionTimelineFollow(
  state: TimelineFollow,
  event: TimelineFollowEvent,
): TimelineFollow {
  switch (event.type) {
    case "navigated":
      return state.mode === "released" ? state : { mode: "released", atEnd: true };
    case "followEnd":
      return FOLLOWING;
    case "reachedEnd":
      // 末尾で追従を外した直後には戻さない。一度離れて末尾に戻ったときだけ再開する。
      return state.mode === "released" && !state.atEnd ? FOLLOWING : state;
    case "leftEnd":
      // 返答の途中で高さが変わると、一時的に末尾まで距離ができる。
      return state.mode === "released" && state.atEnd ? { mode: "released", atEnd: false } : state;
  }
}

/** 本文は記録しない。同じ会話で並べ替えや折り返しがあっても行の位置から戻せる。 */
export type ReadingPosition = { atEnd: boolean; top: number; row?: string; offset?: number };
const positions = new Map<string, ReadingPosition>();

export function readTimelinePosition(threadKey: string) {
  return positions.get(threadKey);
}

export function rememberTimelinePosition(threadKey: string, position: ReadingPosition) {
  positions.delete(threadKey);
  positions.set(threadKey, position);
  if (positions.size > 100) {
    const oldest = positions.keys().next().value;
    if (oldest !== undefined) positions.delete(oldest);
  }
}

export function snapshotPosition(node: HTMLElement, content: HTMLElement, atEnd: boolean): ReadingPosition {
  if (atEnd) return { atEnd, top: node.scrollTop };
  const edge = node.getBoundingClientRect().top;
  // 画面の先頭にかかっている行を二分探索。長い履歴の全行を毎フレーム測らない。
  const rows = content.children;
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const middle = (lo + hi) >>> 1;
    if (rows[middle].getBoundingClientRect().bottom <= edge) lo = middle + 1;
    else hi = middle;
  }
  const row = rows[lo];
  const id = row?.getAttribute("data-timeline-row");
  return id
    ? { atEnd, top: node.scrollTop, row: id, offset: row.getBoundingClientRect().top - edge }
    : { atEnd, top: node.scrollTop };
}

export function restoreTop(node: HTMLElement, content: HTMLElement, position: ReadingPosition) {
  if (position.atEnd) return node.scrollHeight;
  if (position.row) {
    const row = Array.from(content.children).find((item) => item.getAttribute("data-timeline-row") === position.row);
    if (row) return node.scrollTop + row.getBoundingClientRect().top - node.getBoundingClientRect().top - (position.offset ?? 0);
  }
  return position.top;
}
