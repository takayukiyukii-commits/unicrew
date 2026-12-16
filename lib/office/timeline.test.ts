import { expect, it } from "vitest";
import {
  createUpwardScrollDetector, FOLLOWING, initialTimelineFollow, isTimelineScrollTarget,
  readTimelinePosition, rememberTimelinePosition, restoreTop, snapshotPosition, transitionTimelineFollow,
} from "./timeline";

it("手で戻ったときだけ追従を外し、途中の追記でも再開しない。末尾まで戻すと再開", () => {
  const detached = transitionTimelineFollow(FOLLOWING, { type: "navigated" });
  expect(detached.mode).toBe("released");
  expect(transitionTimelineFollow(detached, { type: "reachedEnd" })).toEqual(detached);
  const reading = transitionTimelineFollow(detached, { type: "leftEnd" });
  expect(transitionTimelineFollow(reading, { type: "leftEnd" })).toEqual(initialTimelineFollow(false));
  expect(transitionTimelineFollow(reading, { type: "reachedEnd" })).toBe(FOLLOWING);
  expect(transitionTimelineFollow(detached, { type: "followEnd" })).toBe(FOLLOWING);
  expect(transitionTimelineFollow(FOLLOWING, { type: "leftEnd" })).toBe(FOLLOWING);
});

it("コードを横に読むとき、内側のスクロール、別の会話の操作は除く", () => {
  const outer = document.createElement("div");
  const inner = outer.appendChild(document.createElement("pre"));
  document.body.appendChild(outer);
  try {
    expect(isTimelineScrollTarget(inner, outer, -1, { deltaX: 9, shiftKey: false })).toBe(false);
    expect(isTimelineScrollTarget(inner, outer, -5, { deltaX: 0, shiftKey: true })).toBe(false);
    expect(isTimelineScrollTarget(document.body, outer, -2)).toBe(false);
    inner.style.overflowY = "auto";
    inner.scrollTop = 3;
    expect(isTimelineScrollTarget(inner, outer, -2)).toBe(false);
    inner.scrollTop = 0;
    expect(isTimelineScrollTarget(inner, outer, -2)).toBe(true);
  } finally { outer.remove(); }
});

it("小さな上向き移動も足し、記録からの復元や履歴の高さの減少と区別する", () => {
  const up = createUpwardScrollDetector({ top: 10, height: 40 });
  expect(up({ top: 9.25, height: 40 })).toBe(false);
  expect(up({ top: 8.5, height: 40 })).toBe(true);
  expect(up({ top: 5, height: 38 })).toBe(false);
  expect(up({ top: 2, height: 38, programmatic: true })).toBe(false);
});

it("先頭の発言に対して位置を記録する。再表示で幅が変わっても行を保ち、削除済みなら距離に戻す", () => {
  const view = document.createElement("div");
  const body = view.appendChild(document.createElement("div"));
  const rect = (top: number) => () => ({ top, bottom: top + 45 } as DOMRect);
  view.getBoundingClientRect = rect(100);
  view.scrollTop = 100;
  for (const [i, top] of [0, 40, 80, 120, 160].entries()) {
    const row = body.appendChild(document.createElement("div"));
    row.dataset.timelineRow = String(i);
    row.getBoundingClientRect = rect(top);
  }
  const pos = snapshotPosition(view, body, false);
  expect(pos).toEqual({ atEnd: false, top: 100, row: "2", offset: -20 });
  body.children[2].getBoundingClientRect = rect(153);
  expect(restoreTop(view, body, pos)).toBe(173);
  body.children[2].remove();
  expect(restoreTop(view, body, pos)).toBe(100);
  expect(snapshotPosition(view, body, true)).toEqual({ atEnd: true, top: 100 });
});

it("読み位置は会話ごとに直近100件まで保存し、再訪した会話を優先", () => {
  for (let n = 0; n < 100; n++) rememberTimelinePosition(String(n), { atEnd: false, top: n });
  rememberTimelinePosition("0", { atEnd: true, top: 440 });
  rememberTimelinePosition("other", { atEnd: false, top: 72 });
  expect(readTimelinePosition("0")).toEqual({ atEnd: true, top: 440 });
  expect(readTimelinePosition("1")).toBeUndefined();
  expect(readTimelinePosition("2")?.top).toBe(2);
  expect(readTimelinePosition("other")?.top).toBe(72);
});
