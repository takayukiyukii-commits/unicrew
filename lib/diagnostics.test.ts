// @vitest-environment node
import { expect, it } from "vitest";
import { resourceReport } from "./diagnostics";

it("空きゼロと取得失敗を区別し、計測値の境界で知らせる", () => {
  const data = { cpu_percent: 90, memory_percent: 90, free_bytes: 0 };
  expect(resourceReport(data, "0.7.1", "ja")).toMatchObject({ missing: false, busy: true, pressure: true, low: true });
  expect(resourceReport({ cpu_percent: 89, memory_percent: 89, free_bytes: 2 * 1024 ** 3 }, "0.7.1", "en"))
    .toMatchObject({ missing: false, busy: false, pressure: false, low: false });
  expect(resourceReport({ cpu_percent: 101, memory_percent: NaN, free_bytes: null }, "0.7.1", "en"))
    .toMatchObject({ missing: true, busy: false, pressure: false, low: false });
});

it("診断文は版と数値だけで作り、余分な欄や異常な版をコピーしない", () => {
  const data = { cpu_percent: 2, memory_percent: 24, free_bytes: 1024 ** 3, extra: "private text" };
  expect(resourceReport(data, "0.7.1 private", "en").snapshot)
    .toBe("UNICREW —\nCPU  2%\nMemory used  24%\nFree on app data drive  1.00 GiB");
});
