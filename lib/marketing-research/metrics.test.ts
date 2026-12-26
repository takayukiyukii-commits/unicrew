import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMetricsReader, manualReport, readApprovedMetrics, type MetricsGrant, type MetricsRequest } from "./metrics";
import { type MetricsTransport, type Provider, completedPeriod, providers } from "./providers";

const now = Date.UTC(2026, 11, 26, 23, 59, 58);
const scope = { jobId: "job-a", profileId: "work", site: "https://example.org" };
const request = (provider: Provider): MetricsRequest => ({ ...scope, provider, days: 7, readOnly: true });
const grant = (provider: Provider): MetricsGrant => ({
  ...scope, provider, permission: "read", connectionId: "local-id", resourceId: "1234567890",
  cost: "no-additional-charge", timeZone: "UTC", expiresAt: now + 1000,
});
const period = { startDate: "2026-12-19", endDate: "2026-12-25" };
const signal = () => new AbortController().signal;
const marker = "not-for-display";
const rows = {
  ga4: { metadata: { timeZone: "Etc/UTC" }, rowCount: 1, metricHeaders: [{ name: "sessions" }, { name: "keyEvents" }],
    rows: [{ metricValues: [{ value: "32" }, { value: "1.25" }] }], account: marker },
  ads: { results: [{ customer: { timeZone: "UTC" }, metrics: { impressions: "121", clicks: "0", conversions: 2.2, other: marker } }] },
  meta: { data: [{ date_start: period.startDate, date_stop: period.endDate, impressions: "99", clicks: "3", actions: [
    { action_type: "omni_purchase", value: "1" }, { action_type: "offsite_conversion.fb_pixel_purchase", value: "1" },
  ], other: marker }] },
};
function mockProvider() {
  return {
    ga4Report: vi.fn<MetricsTransport["ga4Report"]>().mockResolvedValue(rows.ga4),
    googleAdsTotals: vi.fn<MetricsTransport["googleAdsTotals"]>().mockResolvedValue(rows.ads),
    metaInsights: vi.fn<MetricsTransport["metaInsights"]>().mockResolvedValue(rows.meta),
  };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });

it("7日と28日はUTCの前日まで。年と月をまたぐ", () => {
  expect(completedPeriod(7, now, "UTC")).toEqual(period);
  expect(completedPeriod(28, Date.UTC(2027, 0, 2), "UTC")).toEqual({ startDate: "2026-12-05", endDate: "2027-01-01" });
});

it("3社の固定の集計要求と結果を照合し、IDや原文を表示用に返さない", async () => {
  const transport = mockProvider();
  const read = createMetricsReader((_, provider) => grant(provider), transport);
  const expected = {
    ga4: { sessions: 32, keyEvents: 1.25 }, "google-ads": { impressions: 121, clicks: 0, conversions: 2.2 },
    "meta-ads": { impressions: 99, clicks: 3, purchases: 1 },
  };
  for (const provider of providers) {
    const result = await readApprovedMetrics(request(provider), read, signal());
    expect(result).toEqual({ ok: true, provider, source: "connected", period, timeZone: "UTC", observedAt: now, totals: expected[provider] });
    expect(JSON.stringify(result)).not.toContain(marker);
  }
  const base = { ...scope, connectionId: "local-id", resourceId: "1234567890", expiresAt: now + 1000, timeZone: "UTC" };
  expect(transport.ga4Report.mock.calls[0][0]).toEqual({ ...base, version: "v1beta", dateRanges: [period],
    metrics: [{ name: "sessions" }, { name: "keyEvents" }], limit: "1" });
  expect(transport.googleAdsTotals.mock.calls[0][0]).toEqual({ ...base, version: "v26",
    query: "SELECT customer.time_zone, metrics.impressions, metrics.clicks, metrics.conversions FROM customer WHERE segments.date BETWEEN '2026-12-19' AND '2026-12-25' LIMIT 1" });
  expect(transport.metaInsights.mock.calls[0][0]).toEqual({ ...base, version: "v27.0", fields: "impressions,clicks,actions,date_start,date_stop",
    time_range: { since: period.startDate, until: period.endDate }, level: "account", time_increment: "all_days", limit: 1 });
  for (const call of Object.values(transport)) expect(call).toHaveBeenCalledOnce();
});

it("未接続、範囲違い、期限切れ、請求の可能性、時間帯不明、異常なIDなら通信しない", async () => {
  const transport = mockProvider();
  expect(await readApprovedMetrics(request("ga4"), undefined, signal())).toEqual({ ok: false, reason: "disconnected" });
  for (const [reason, change] of [
    ["disconnected", undefined], ["permission", { resourceId: "1/extra" }], ["permission", { jobId: "other" }],
    ["permission", { provider: "meta-ads" }], ["permission", { profileId: "other" }], ["permission", { site: "https://other.example" }],
    ["permission", { permission: "write" }], ["cost", { cost: "unknown" }],
    ["expired", { expiresAt: now }], ["timeZone", { timeZone: "invalid-zone" }],
  ] as const) {
    const read = createMetricsReader(() => change ? { ...grant("ga4"), ...change } as MetricsGrant : undefined, transport);
    expect(await read(request("ga4"), signal())).toEqual({ ok: false, reason });
  }
  const read = createMetricsReader(() => grant("ga4"), transport);
  expect((await read({ ...request("ga4"), days: 14 } as unknown as MetricsRequest, signal())).ok).toBe(false);
  for (const call of Object.values(transport)) expect(call).not.toHaveBeenCalled();
});

it("通信中に接続を解除・変更・期限切れにしたら取得済みの集計も返さない", async () => {
  for (const change of ["disconnected", "permission", "expired"]) {
    const transport = mockProvider();
    vi.setSystemTime(now);
    let approval: MetricsGrant | undefined = grant("ga4");
    transport.ga4Report.mockImplementationOnce(async () => {
      if (change === "disconnected") approval = undefined;
      if (change === "permission") approval!.resourceId = "234";
      if (change === "expired") vi.setSystemTime(now + 2000);
      return rows.ga4;
    });
    const read = createMetricsReader(() => approval, transport);
    expect(await read(request("ga4"), signal())).toEqual({ ok: false, reason: change });
    expect(transport.ga4Report).toHaveBeenCalledOnce();
  }
});

it("未取得・サンプリング・複数行・期間違い・例外では数字を補わず、再試行や次ページ取得をしない", async () => {
  const transport = mockProvider();
  const read = createMetricsReader((_, provider) => grant(provider), transport);
  for (const bad of [{}, { ...rows.ga4, metadata: { timeZone: "UTC", samplingMetadatas: [{}] } },
    { ...rows.ga4, rowCount: 2 }, { ...rows.ga4, metadata: { timeZone: "Asia/Tokyo" } }]) {
    transport.ga4Report.mockResolvedValueOnce(bad);
    expect((await read(request("ga4"), signal())).ok).toBe(false);
  }
  transport.metaInsights.mockResolvedValueOnce({ data: [{ ...rows.meta.data[0], date_start: "2025-01-01" }] });
  transport.googleAdsTotals.mockRejectedValueOnce(Error(marker));
  expect(await read(request("meta-ads"), signal())).toEqual({ ok: false, reason: "unavailable" });
  expect(await read(request("google-ads"), signal())).toEqual({ ok: false, reason: "unavailable" });
  expect(transport.metaInsights).toHaveBeenCalledOnce();
  expect(transport.googleAdsTotals).toHaveBeenCalledOnce();
});

it("欠測、負数、無限大を0にせず、実際の0と手入力は区別する", async () => {
  const transport = mockProvider();
  const read = createMetricsReader((_, provider) => grant(provider), transport);
  transport.metaInsights.mockResolvedValueOnce({ data: [{ ...rows.meta.data[0], actions: [], impressions: -1, clicks: "0" }] });
  expect(await read(request("meta-ads"), signal())).toMatchObject({ ok: true, totals: { clicks: 0 } });
  expect(manualReport("ga4", period, "UTC", { sessions: " ", keyEvents: Infinity })).toBeUndefined();
  expect(manualReport("google-ads", period, "UTC", { clicks: 0 }))
    .toEqual({ ok: true, provider: "google-ads", period, timeZone: "UTC", source: "manual", observedAt: now, totals: { clicks: 0 } });
});

it("日本の翌日や夏時間の切替でも、対象の暦日で集計する。許可の解決は非同期でも前後2回", async () => {
  const transport = mockProvider();
  const tokyo = { ...grant("ga4"), timeZone: "Asia/Tokyo" };
  const resolve = vi.fn(async () => tokyo);
  transport.ga4Report.mockResolvedValueOnce({ ...rows.ga4, metadata: { timeZone: tokyo.timeZone } });
  const read = createMetricsReader(resolve, transport);
  const local = { startDate: "2026-12-20", endDate: "2026-12-26" };
  expect(await readApprovedMetrics(request("ga4"), read, signal())).toMatchObject({ ok: true, period: local, timeZone: "Asia/Tokyo" });
  expect(transport.ga4Report.mock.calls[0][0].dateRanges).toEqual([local]);
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(completedPeriod(7, Date.UTC(2026, 2, 9, 4, 10), "America/New_York"))
    .toEqual({ startDate: "2026-03-02", endDate: "2026-03-08" });
});

it("専用処理の固定失敗を保持し、例外の詳細を返さない", async () => {
  const transport = mockProvider();
  const read = createMetricsReader(() => grant("ga4"), transport);
  for (const reason of ["permission", "expired", "cost", "quota"]) {
    transport.ga4Report.mockResolvedValueOnce({ ok: false, reason, detail: marker });
    expect(await readApprovedMetrics(request("ga4"), read, signal())).toEqual({ ok: false, reason });
  }
  transport.ga4Report.mockRejectedValueOnce({ ok: false, reason: "quota", detail: marker });
  expect(await read(request("ga4"), signal())).toEqual({ ok: false, reason: "quota" });
});

it("取得側が停止通知を無視しても続けて二重の要求を送らない", async () => {
  const transport = mockProvider();
  transport.ga4Report.mockImplementationOnce(() => new Promise(() => {}));
  const read = createMetricsReader(() => grant("ga4"), transport);
  const pending = read(request("ga4"), signal());
  await vi.advanceTimersByTimeAsync(30000);
  expect(await pending).toEqual({ ok: false, reason: "timeout" });
  expect(transport.ga4Report.mock.calls[0][1].aborted).toBe(true);
  expect((await read(request("ga4"), signal())).ok).toBe(false);
  expect(transport.ga4Report).toHaveBeenCalledOnce();
});

it("手入力は時間帯と期間を明示し、全角・桁区切りを読み、不正な桁区切りは拒否する", () => {
  const data = { impressions: "１，２００", clicks: "１５", conversions: "３．５" };
  expect(manualReport("google-ads", period, "Asia/Tokyo", data)).toMatchObject({
    timeZone: "Asia/Tokyo", totals: { impressions: 1200, clicks: 15, conversions: 3.5 },
  });
  expect(manualReport("google-ads", period, "", data)).toBeUndefined();
  expect(manualReport("google-ads", { ...period, startDate: "2026-02-31" }, "UTC", data)).toBeUndefined();
  expect(manualReport("google-ads", period, "UTC", { ...data, clicks: "1,20" })).toBeUndefined();
  expect(manualReport("google-ads", period, "UTC", { ...data, clicks: -1 })).toBeUndefined();
});
