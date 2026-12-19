import { afterEach, expect, it, vi } from "vitest";
import { startRoutineClock } from "./routine-clock";

afterEach(() => { vi.useRealTimers(); });

it("起動時の確認の後、起動秒でなく分の先頭に合わせ、閉じたら止まる", () => {
  vi.useFakeTimers({now:38_800});
  const hits:number[] = [];
  const dispose = startRoutineClock(()=>hits.push(Date.now()));
  vi.advanceTimersByTime(21_199);
  expect(hits).toEqual([43_800]);
  vi.advanceTimersByTime(60_030);
  expect(hits).toEqual([43_800,60_025,120_025]);
  dispose();
  vi.advanceTimersByTime(180_000);
  expect(hits).toHaveLength(3);
});

it("分が変わる直前に開いても起動確認を二重にしない", () => {
  vi.useFakeTimers({now:59_500});
  const hits:number[]=[];
  const dispose=startRoutineClock(()=>hits.push(Date.now()));
  vi.advanceTimersByTime(7_000);
  expect(hits).toEqual([60_025]);
  dispose();
});

it("壁時計を進めた後も次の分で合わせ直す", () => {
  vi.useFakeTimers({now:0});
  const hits:number[]=[];
  const dispose=startRoutineClock(()=>hits.push(Date.now()));
  vi.setSystemTime(90_000);
  vi.advanceTimersByTime(30_025);
  expect(hits).toEqual([95_000,120_025]);
  dispose();
});
