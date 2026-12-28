// @vitest-environment node
import { describe, expect, it } from "vitest";
import { nextRunAt, ROUTINE_TEMPLATES, runsOnDay, shouldFire, markFired, type Routine } from "./routines";

function mk(schedule: Routine["schedule"], createdAt = new Date(2026, 11, 1, 0, 0).getTime()): Routine {
  return { id: "r1", label: "x", prompt: "p", schedule, enabled: true, createdAt };
}

// 2026-12-14 は月曜、12-19 は土曜、12-18 は金曜
const MON_0905 = new Date(2026, 11, 14, 9, 5);
const SAT_0905 = new Date(2026, 11, 19, 9, 5);
const FRI_1700 = new Date(2026, 11, 18, 17, 0);

describe("予定の型", () => {
  it("毎日：前の版の保存（type daily）はそのまま動く", () => {
    expect(shouldFire(mk({ type: "daily", hour: 9, minute: 0 }), MON_0905)).toBe(true);
    expect(shouldFire(mk({ type: "daily", hour: 9, minute: 0 }), SAT_0905)).toBe(true);
  });

  it("平日：土曜は動かない", () => {
    const r = mk({ type: "weekdays", hour: 9, minute: 0 });
    expect(shouldFire(r, MON_0905)).toBe(true);
    expect(shouldFire(r, SAT_0905)).toBe(false);
  });

  it("曜日指定：金曜だけ", () => {
    const r = mk({ type: "weekly", hour: 17, minute: 0, days: [5] });
    expect(shouldFire(r, FRI_1700)).toBe(true);
    expect(shouldFire(r, MON_0905)).toBe(false);
  });

  it("同じ日に2回動かない", () => {
    let list = [mk({ type: "weekdays", hour: 9, minute: 0 })];
    list = markFired(list, "r1", MON_0905);
    expect(shouldFire(list[0], new Date(2026, 11, 14, 10, 0))).toBe(false);
  });

  it("時間ごと：作ってから3時間たったら動き、動いたらまた3時間待つ", () => {
    const created = new Date(2026, 11, 14, 6, 0).getTime();
    let list = [mk({ type: "interval", hour: 0, minute: 0, everyHours: 3 }, created)];
    expect(shouldFire(list[0], new Date(2026, 11, 14, 8, 59))).toBe(false);
    expect(shouldFire(list[0], new Date(2026, 11, 14, 9, 0))).toBe(true);
    list = markFired(list, "r1", new Date(2026, 11, 14, 9, 0));
    expect(shouldFire(list[0], new Date(2026, 11, 14, 11, 59))).toBe(false);
    expect(shouldFire(list[0], new Date(2026, 11, 14, 12, 0))).toBe(true);
  });

  it("止めた予定は動かない", () => {
    const r = { ...mk({ type: "daily", hour: 9, minute: 0 }), enabled: false };
    expect(shouldFire(r, MON_0905)).toBe(false);
    expect(nextRunAt(r, MON_0905)).toBeNull();
  });

  it("runsOnDay：平日は1〜5", () => {
    const sc = { type: "weekdays" as const, hour: 0, minute: 0 };
    expect([0, 1, 2, 3, 4, 5, 6].map((d) => runsOnDay(sc, d))).toEqual([false, true, true, true, true, true, false]);
  });

  it("次に動く時刻：土曜の朝なら平日の予定は月曜", () => {
    const n = nextRunAt(mk({ type: "weekdays", hour: 9, minute: 0 }), SAT_0905);
    expect(n?.getDay()).toBe(1);
    expect(n?.getHours()).toBe(9);
  });

  it("次に動く時刻：今日もう動いたら明日", () => {
    let list = [mk({ type: "daily", hour: 9, minute: 0 })];
    list = markFired(list, "r1", MON_0905);
    const n = nextRunAt(list[0], MON_0905);
    expect(n?.getDate()).toBe(15);
  });

  it("見本は3つ、どれも読める予定", () => {
    expect(ROUTINE_TEMPLATES.map((t) => t.id)).toEqual(["morning-report", "weekly-review", "nightly-check"]);
  });
});
