import { isRecord } from "../site-inspection/boundary";
import type { InspectionIdentity } from "../site-inspection/types";

export const providers = ["ga4", "google-ads", "meta-ads"] as const;
export type Provider = typeof providers[number];
export type Period = { startDate: string; endDate: string };
export const fields = {
  ga4: ["sessions", "keyEvents"],
  "google-ads": ["impressions", "clicks", "conversions"],
  "meta-ads": ["impressions", "clicks", "purchases"],
} as const;
export type Metric = typeof fields[Provider][number];
export type Totals = Partial<Record<Metric, number>>;

export const requirements = {
  ga4: { scope: "https://www.googleapis.com/auth/analytics.readonly", version: "v1beta" },
  "google-ads": { scope: "https://www.googleapis.com/auth/adwords", version: "v26" },
  "meta-ads": { scope: "ads_read", version: "v27.0" },
} as const;

export function timeZoneOf(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z_+-]+(?:\/[A-Za-z_0-9+-]+){0,2}$/.test(value) || value.length > 64) return;
  try { return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone; }
  catch { return; }
}

// 対象での暦日を最初に求める。経過時間で前日を引くと夏時間の切替で日付がずれる。
export function completedPeriod(days: 7 | 28, now: number, timeZone: string): Period {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(now);
  const part = (key: string) => Number(parts.find(p => p.type === key)?.value);
  const today = Date.UTC(part("year"), part("month") - 1, part("day"));
  const date = (offset: number) => new Date(today - offset * 86_400_000).toISOString().slice(0, 10);
  return { startDate: date(days), endDate: date(1) };
}

const failures = ["disconnected", "permission", "expired", "cost", "quota", "timeZone", "timeout", "cancelled", "unavailable"] as const;
export type MetricFailure = typeof failures[number];
export type TransportFailure = { ok: false; reason: MetricFailure };
export function transportFailure(value: unknown): TransportFailure | undefined {
  if (!isRecord(value) || value.ok !== false) return;
  return { ok: false, reason: failures.find(item => item === value.reason) ?? "unavailable" };
}

// 接続先は専用のバックエンドが決める。任意 URL・ヘッダー・任意の検索式を受ける入口は持たない。
// 返答も指定した集計の投影だけ。通信の生データ、ページ送り先、エラー本文は境界の手前で破棄する。
type Source = InspectionIdentity & { connectionId: string; resourceId: string; expiresAt: number; timeZone: string };
// 失敗は TransportFailure だけで返す。中止通知を受けたら実際の通信も停止させる。
type Reply = Promise<Record<string, unknown> | TransportFailure>;
export interface MetricsTransport {
  ga4Report: (input: Source & {
    version: "v1beta"; dateRanges: [Period]; metrics: [{ name: "sessions" }, { name: "keyEvents" }]; limit: "1";
  }, signal: AbortSignal) => Reply;
  googleAdsTotals: (input: Source & {
    version: "v26"; query: ReturnType<typeof googleAdsQuery>;
  }, signal: AbortSignal) => Reply;
  metaInsights: (input: Source & {
    version: "v27.0"; fields: "impressions,clicks,actions,date_start,date_stop"; level: "account";
    time_range: { since: string; until: string }; time_increment: "all_days"; limit: 1;
  }, signal: AbortSignal) => Reply;
}

// 専用処理に渡す固定の GAQL。任意の条件は付け足さない。
function googleAdsQuery(period: Period) {
  return `SELECT customer.time_zone, metrics.impressions, metrics.clicks, metrics.conversions FROM customer WHERE segments.date BETWEEN '${period.startDate}' AND '${period.endDate}' LIMIT 1` as const;
}

function amount(value: unknown, integer: boolean): number | undefined {
  if (typeof value === "string" && /^\d{1,16}(?:\.\d+)?$/.test(value)) value = Number(value);
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER ||
      (integer && !Number.isInteger(value))) return;
  return value;
}

// 欠測はキーごと省略する。GA4のキーイベント、広告のコンバージョン、Metaの購入は別々に扱う。
export function metricTotals(provider: Provider, raw: unknown): Totals | undefined {
  if (!isRecord(raw)) return;
  const values: Totals = {};
  for (const key of fields[provider]) {
    const value = amount(raw[key], key === "sessions" || key === "impressions" || key === "clicks");
    if (value !== undefined) values[key] = value;
  }
  if (Object.keys(values).length) return values;
}

function singleRow(data: unknown) {
  return Array.isArray(data) && data.length === 1 && isRecord(data[0]) ? data[0] : undefined;
}

function ga4Totals(raw: unknown, timeZone: string) {
  if (!isRecord(raw) || !isRecord(raw.metadata) || timeZoneOf(raw.metadata.timeZone) !== timeZoneOf(timeZone) ||
      raw.metadata.subjectToThresholding || raw.metadata.dataLossFromOtherRow ||
      (Array.isArray(raw.metadata.samplingMetadatas) && raw.metadata.samplingMetadatas.length) ||
      raw.rowCount !== 1 || !Array.isArray(raw.metricHeaders) || raw.metricHeaders.length !== 2 ||
      raw.metricHeaders[0]?.name !== "sessions" || raw.metricHeaders[1]?.name !== "keyEvents") return;
  const values = singleRow(raw.rows)?.metricValues;
  if (!Array.isArray(values) || values.length !== 2) return;
  return metricTotals("ga4", { sessions: values[0]?.value, keyEvents: values[1]?.value });
}

function googleTotals(raw: unknown, timeZone: string) {
  if (!isRecord(raw) || raw.nextPageToken) return;
  const row = singleRow(raw.results);
  if (!row || !isRecord(row.customer) || timeZoneOf(row.customer.timeZone) !== timeZoneOf(timeZone)) return;
  return metricTotals("google-ads", row.metrics);
}

function metaTotals(raw: unknown, period: Period) {
  if (!isRecord(raw) || raw.hasMore === true || (isRecord(raw.paging) && raw.paging.next)) return;
  const row = singleRow(raw.data);
  if (!row || row.date_start !== period.startDate || row.date_stop !== period.endDate) return;
  // 広告内とサイト内で同じ購入が重なり得るので、複数の action_type は合算しない。
  const purchases = Array.isArray(row.actions) ?
    row.actions.filter(action => action?.action_type === "omni_purchase") : [];
  return metricTotals("meta-ads", { impressions: row.impressions, clicks: row.clicks,
    purchases: purchases.length === 1 ? purchases[0].value : undefined });
}

export async function readProvider(
  transport: MetricsTransport, provider: Provider, source: Source, period: Period, signal: AbortSignal,
) {
  const { jobId, profileId, site, connectionId, resourceId, expiresAt, timeZone } = source;
  const binding = { jobId, profileId, site, connectionId, resourceId, expiresAt, timeZone };
  const now = Date.now();
  if (!([7, 28] as const).some(days => {
    const expected = completedPeriod(days, now, timeZone);
    return period.startDate === expected.startDate && period.endDate === expected.endDate;
  })) return;
  let raw: unknown;
  switch (provider) {
    case "ga4":
      raw = await transport.ga4Report({
        ...binding, version: requirements.ga4.version, dateRanges: [{ ...period }],
        metrics: [{ name: "sessions" }, { name: "keyEvents" }], limit: "1",
      }, signal);
      return transportFailure(raw) ?? ga4Totals(raw, timeZone);
    case "google-ads":
      raw = await transport.googleAdsTotals({
        ...binding, version: requirements["google-ads"].version, query: googleAdsQuery(period),
      }, signal);
      return transportFailure(raw) ?? googleTotals(raw, timeZone);
    case "meta-ads":
      raw = await transport.metaInsights({
        ...binding, version: requirements["meta-ads"].version,
        fields: "impressions,clicks,actions,date_start,date_stop", level: "account",
        time_range: { since: period.startDate, until: period.endDate }, time_increment: "all_days", limit: 1,
      }, signal);
      return transportFailure(raw) ?? metaTotals(raw, period);
  }
}
