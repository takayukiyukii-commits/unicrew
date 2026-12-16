import { describe, expect, it, beforeEach } from "vitest";
import { loadRoutines, saveRoutines, nextRunAt, type Routine } from "./routines";

function ensureLocalStorage() {
  if (typeof globalThis.localStorage !== "undefined") return;
  const store = new Map<string, string>();
  (globalThis as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as Storage;
}

const KEY = "unicrew.routines.v1";

describe("loadRoutines（監査R1: 破損データの防御）", () => {
  beforeEach(() => {
    ensureLocalStorage();
    localStorage.clear();
  });

  it("非配列は [] を返す", () => {
    localStorage.setItem(KEY, '{"id":"x"}');
    expect(loadRoutines()).toEqual([]);
  });

  it("schedule 欠落の要素は捨てる（管理画面・発火判定を落とさない）", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify([
        { id: "bad", threadId: "t", prompt: "p", enabled: true }, // schedule 無し
        {
          id: "ok",
          threadId: "t",
          prompt: "p",
          enabled: true,
          schedule: { hour: 9, minute: 0 },
        },
      ]),
    );
    const rs = loadRoutines();
    expect(rs.length).toBe(1);
    expect(rs[0].id).toBe("ok");
  });

  it("hour/minute が数値でない要素は捨てる", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify([
        {
          id: "x",
          threadId: "t",
          prompt: "p",
          enabled: true,
          schedule: { hour: "9", minute: 0 },
        },
      ]),
    );
    expect(loadRoutines()).toEqual([]);
  });

  it("壊れたJSONは [] を返す", () => {
    localStorage.setItem(KEY, "[not json");
    expect(loadRoutines()).toEqual([]);
  });
});

import { initialLastFiredDay, shouldFire } from "./routines";

describe("initialLastFiredDay + shouldFire（監査R3: 即時発火防止）", () => {
  it("当日の過去時刻で作成したら発火済み扱い（即時発火しない）", () => {
    const now = new Date(2026, 0, 1, 18, 0, 0); // 18:00
    const stamp = initialLastFiredDay(9, 0, now); // 09:00 は過去
    expect(stamp).toBeTruthy();
    const routine = {
      id: "x", label: "l", threadId: "t", prompt: "p", enabled: true,
      createdAt: 0,
      schedule: { type: "daily" as const, hour: 9, minute: 0, lastFiredDay: stamp },
    };
    expect(shouldFire(routine as never, now)).toBe(false);
  });

  it("未来時刻で作成したら undefined（当日中に発火する）", () => {
    const now = new Date(2026, 0, 1, 8, 0, 0); // 08:00
    expect(initialLastFiredDay(9, 0, now)).toBeUndefined();
  });
});

describe("loadRoutines（段1：予定の型を足した後）", () => {
  beforeEach(() => {
    ensureLocalStorage();
    localStorage.clear();
  });

  it("知らない型・曜日の無い曜日指定・範囲外の間隔は捨て、正しいものは残す", () => {
    const base = { threadId: "t", prompt: "p", enabled: true, label: "l", createdAt: 0 };
    localStorage.setItem(
      KEY,
      JSON.stringify([
        { ...base, id: "unknown", schedule: { type: "monthly", hour: 9, minute: 0 } },
        { ...base, id: "nodays", schedule: { type: "weekly", hour: 9, minute: 0, days: [] } },
        { ...base, id: "baddays", schedule: { type: "weekly", hour: 9, minute: 0, days: [7] } },
        { ...base, id: "bigint", schedule: { type: "interval", hour: 0, minute: 0, everyHours: 25 } },
        { ...base, id: "weekly", schedule: { type: "weekly", hour: 9, minute: 0, days: [1, 3] } },
        { ...base, id: "interval", schedule: { type: "interval", hour: 0, minute: 0, everyHours: 2 } },
        { ...base, id: "weekdays", schedule: { type: "weekdays", hour: 9, minute: 0 } },
      ]),
    );
    expect(loadRoutines().map((r) => r.id)).toEqual(["weekly", "interval", "weekdays"]);
  });
});

describe("保存先を分ける（前の版に戻しても、指定していない日に動かさない）", () => {
  beforeEach(() => {
    ensureLocalStorage();
    localStorage.clear();
  });

  const base = { threadId: "t", prompt: "p", enabled: true, label: "l", createdAt: 0 };
  const list: Routine[] = [
    { ...base, id: "d", schedule: { type: "daily", hour: 9, minute: 0 } },
    { ...base, id: "w", schedule: { type: "weekly", hour: 17, minute: 0, days: [5] } },
    { ...base, id: "i", schedule: { type: "interval", hour: 0, minute: 0, everyHours: 3 } },
  ];

  it("前の版が読む v1 には「毎日」だけ、v2 には全部", () => {
    saveRoutines(list);
    const v1 = JSON.parse(localStorage.getItem("unicrew.routines.v1")!) as Routine[];
    const v2 = JSON.parse(localStorage.getItem("unicrew.routines.v2")!) as Routine[];
    expect(v1.map((r) => r.id)).toEqual(["d"]);
    expect(v2.map((r) => r.id)).toEqual(["d", "w", "i"]);
    expect(loadRoutines().map((r) => r.id)).toEqual(["d", "w", "i"]);
  });

  it("v2 が無い（前の版の保存だけ）ときは v1 を読む", () => {
    localStorage.setItem("unicrew.routines.v1", JSON.stringify([list[0]]));
    expect(loadRoutines().map((r) => r.id)).toEqual(["d"]);
  });
});

describe("次に動く時刻の表示（実際に動く時刻と合わせる）", () => {
  it("平日9時・前回が金曜・月曜10時に見る→いまから動く（明日とは出さない）", () => {
    const r: Routine = { id: "x", label: "l", prompt: "p", enabled: true, createdAt: 0, schedule: { type: "weekdays", hour: 9, minute: 0, lastFiredDay: "2026-12-11" } };
    const now = new Date(2026, 11, 14, 10, 0, 0);
    expect(nextRunAt(r, now)?.getTime()).toBe(now.getTime());
  });
});

describe("保存できないとき、同じ指示を二度送らない（2026-12-13 監査）", () => {
  beforeEach(() => {
    ensureLocalStorage();
    localStorage.clear();
  });

  it("書けなかったら false。そのあとの読み込みは写し（実行済み）を返す。書けたら写しを捨てる", async () => {
    const { vi } = await import("vitest");
    const r: Routine = { id: "d", label: "l", prompt: "p", enabled: true, createdAt: 0, threadId: "", schedule: { type: "daily", hour: 9, minute: 0 } };
    localStorage.setItem("unicrew.routines.v1", JSON.stringify([r]));
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });
    const fired = { ...r, schedule: { ...r.schedule, lastFiredDay: "2026-12-14" } };
    expect(saveRoutines([fired])).toBe(false);
    expect(loadRoutines()[0].schedule.lastFiredDay).toBe("2026-12-14");
    spy.mockRestore();
    // 別の所で時刻を変えた予定には、古い記録を重ねない（10時に変えたら、その日の10時に動く）
    localStorage.setItem("unicrew.routines.v1", JSON.stringify([{ ...r, schedule: { ...r.schedule, hour: 10 } }]));
    expect(loadRoutines()[0].schedule.lastFiredDay).toBeUndefined();
    // 書けないあいだに別の所で消された予定は、生き返らせない
    localStorage.setItem("unicrew.routines.v1", "[]");
    expect(loadRoutines()).toEqual([]);
    // 消えたのを読んだあと同じ ID で作り直しても、古い記録は重ならない
    localStorage.setItem("unicrew.routines.v1", JSON.stringify([r]));
    expect(loadRoutines()[0].schedule.lastFiredDay).toBeUndefined();
    localStorage.setItem("unicrew.routines.v1", JSON.stringify([r]));
    expect(saveRoutines([fired])).toBe(true);
    localStorage.setItem("unicrew.routines.v2", JSON.stringify([r]));
    expect(loadRoutines()[0].schedule.lastFiredDay).toBeUndefined();
  });
});
