// @vitest-environment node
import { describe, expect, it } from "vitest";
import { initialLastFiredDay, markFired, nextRunAt, reschedule, sameRoutine, shouldFire, type Routine, type RoutinePlan } from "./routines";

const at = (hour: number, minute = 0, day = 14) => new Date(2026, 11, day, hour, minute); // 12-14 は月曜
const daily = (hour: number, minute = 0): RoutinePlan => ({ type: "daily", hour, minute });
const every = (everyHours: number): RoutinePlan => ({ type: "interval", hour: 0, minute: 0, everyHours });
const make = (plan: RoutinePlan, created = at(0, 0, 1)): Routine => ({ id: "r", label: "名", prompt: "文", enabled: true, createdAt: created.getTime(),
  schedule: { ...plan, lastFiredDay: plan.type === "interval" ? undefined : initialLastFiredDay(plan.hour, plan.minute, created) } });
const edit = (r: Routine, plan: RoutinePlan, now: Date): Routine => ({ ...r, schedule: reschedule(r.schedule, plan, now) });
const ran = (r: Routine, when: Date) => markFired([r], "r", when)[0];

describe("予定を直したときの「いつ動いたか」", () => {
  it("予定を変えていなければ、印をそのまま残す", () => {
    for (const r of [ran(make(daily(9)), at(9)), ran(make(every(3)), at(9)), make({ type: "weekly", hour: 9, minute: 0, days: [5, 1] })]) {
      const { lastFiredDay: _day, lastFiredAt: _at, ...plan } = r.schedule;
      expect(reschedule(r.schedule, { ...plan, ...(plan.days ? { days: [1, 5] } : {}) }, at(10))).toBe(r.schedule);
    }
    expect(shouldFire(edit(ran(make(daily(9)), at(9)), daily(9), at(10)), at(10, 1))).toBe(false);
  });

  it("今日もう動いた予定は、後の時刻・平日・曜日に変えても今日は動かない。明日は動く", () => {
    const before = ran(make(daily(9)), at(9));
    for (const plan of [daily(18), { ...daily(18), type: "weekdays" as const }, { ...daily(18), type: "weekly" as const, days: [1, 2] }]) {
      const next = edit(before, plan, at(10));
      expect(shouldFire(next, at(18, 5))).toBe(false);
      expect(shouldFire(next, at(18, 5, 15))).toBe(true);
    }
    // 続けて2回直しても、今日動いた印は外れない
    const twice = edit(edit(before, daily(9, 30), at(10)), daily(18), at(10, 1));
    expect(shouldFire(twice, at(18, 5))).toBe(false);
    const hourly = edit(ran(make(every(3)), at(9)), daily(18), at(10));
    expect(shouldFire(hourly, at(18, 5))).toBe(false);
  });

  it("今日まだ動いていない予定は、過ぎた時刻に変えても動かず、これからの時刻なら今日動く", () => {
    const before = ran(make(daily(12)), at(12, 0, 13));
    const passed = edit(before, daily(8), at(10));
    expect(shouldFire(passed, at(10, 1))).toBe(false);
    expect(nextRunAt(passed, at(10, 1))).toEqual(at(8, 0, 15));
    const later = edit(before, daily(11), at(10));
    expect(shouldFire(later, at(10, 1))).toBe(false);
    expect(shouldFire(later, at(11))).toBe(true);
    expect(later.schedule.lastFiredDay).toBe("2026-12-13");
  });

  it("時刻を過ぎて登録・変更しただけの印は、動いた印と読まない", () => {
    // 10時に「毎日9時」を作り、すぐ11時に直す。もう一度8時に直しても、12時に直せば今日動く
    const made = make(daily(9), at(10));
    expect(shouldFire(edit(made, daily(11), at(10, 1)), at(11))).toBe(true);
    const twice = edit(edit(ran(made, at(9, 0, 13)), daily(8), at(10, 1)), daily(12), at(10, 2));
    expect(shouldFire(twice, at(12))).toBe(true);
    // 印だけの日は「最後に頼んだ日」に出さない（画面は2つそろったときだけ出す）
    const stamped = edit(ran(make(daily(9)), at(9, 0, 13)), daily(8), at(8, 30));
    expect(stamped.schedule).toMatchObject({ lastFiredDay: "2026-12-14" });
    expect(stamped.schedule.lastFiredAt).toBeUndefined();
  });

  it("何時間ごと に変えた・間隔を変えた直後は動かず、保存した時刻から数える", () => {
    for (const before of [make(daily(9)), ran(make(daily(9)), at(9)), make(every(1)), ran(make(every(6)), at(1, 0, 13))]) {
      const next = edit(before, every(3), at(10));
      expect(shouldFire(next, at(10, 1))).toBe(false);
      expect(shouldFire(next, at(12, 59))).toBe(false);
      expect(shouldFire(next, at(13))).toBe(true);
    }
    // まだ動いていないのに何時間ごと に変え、同じ日に時刻へ戻しても、今日の分は残る
    const back = edit(edit(make(daily(9), at(10)), every(3), at(10, 1)), daily(18), at(10, 2));
    expect(shouldFire(back, at(18))).toBe(true);
  });

  it("前の型の値を残さない", () => {
    expect(reschedule(make({ ...daily(9), type: "weekly", days: [1] }).schedule, daily(18), at(10))).not.toHaveProperty("days");
    expect(reschedule(make(every(3)).schedule, daily(18), at(10))).not.toHaveProperty("everyHours");
  });
});

it("変わっていないかは、名前・指示・予定・送り先で見る。一時停止や動いた記録では変わったと読まない", () => {
  const target = { id: "c", name: "会話", workspace: "D:/one", root: null, branch: null };
  const r = { ...make(daily(9)), target };
  expect(sameRoutine(r, ran({ ...r, enabled: false, background: true, target: { ...target, name: "別名" } }, at(9)))).toBe(true);
  for (const other of [{ ...r, label: "x" }, { ...r, prompt: "x" }, { ...r, target: undefined }, { ...r, target: { ...target, workspace: "D:/two" } },
    { ...r, createdAt: 5 }, { ...r, schedule: daily(8) }, { ...r, schedule: { ...daily(9), type: "weekdays" as const } }]) {
    expect(sameRoutine(r, other)).toBe(false);
    expect(sameRoutine(other, r)).toBe(false);
  }
});
