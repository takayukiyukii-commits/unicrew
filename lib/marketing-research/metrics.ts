import { identityOf, isRecord, sameScope, validId, validIdentity, validTime } from "../site-inspection/boundary";
import { boundedRead } from "../site-inspection/run";
import type { InspectionIdentity } from "../site-inspection/types";
import {
  completedPeriod, fields, metricTotals, providers, readProvider, timeZoneOf, transportFailure,
  type MetricFailure, type MetricsTransport, type Period, type Provider, type Totals, type TransportFailure,
} from "./providers";

export type MetricsRequest = InspectionIdentity & { provider: Provider; days: 7 | 28; readOnly: true };
export type MetricsGrant = InspectionIdentity & {
  provider: Provider;
  connectionId: string;
  resourceId: string;
  permission: "read";
  expiresAt: number;
  timeZone: string;
  cost: "no-additional-charge";
};
type Grant = MetricsGrant | undefined;
export type ResolveMetricsGrant = (scope: InspectionIdentity, provider: Provider, signal: AbortSignal) => Grant | Promise<Grant>;
export type { MetricFailure, TransportFailure };
export type MetricReport = {
  ok: true; source: "connected" | "manual"; provider: Provider; period: Period; timeZone: string; observedAt: number; totals: Totals;
};
export type MetricsResult = MetricReport | TransportFailure;
export type ReadMetrics = (request: MetricsRequest, signal: AbortSignal) => Promise<MetricsResult>;

function validRequest(request: MetricsRequest) {
  return validIdentity(request) && request.readOnly === true && providers.includes(request.provider) &&
    (request.days === 7 || request.days === 28);
}

function denied(request: MetricsRequest, grant: Grant): MetricFailure | undefined {
  if (!grant) return "disconnected";
  if (!sameScope(request, grant) || grant.provider !== request.provider || grant.permission !== "read" ||
      !validId(grant.connectionId) || typeof grant.resourceId !== "string" ||
      !(request.provider === "google-ads" ? /^\d{10}$/ : /^[1-9]\d{0,19}$/).test(grant.resourceId)) return "permission";
  if (!Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= Date.now()) return "expired";
  if (grant.cost !== "no-additional-charge") return "cost";
  if (!timeZoneOf(grant.timeZone)) return "timeZone";
}

const fail = (reason: MetricFailure): TransportFailure => ({ ok: false, reason });

export function createMetricsReader(resolve: ResolveMetricsGrant, transport: MetricsTransport, nativeConfirmation = false): ReadMetrics {
  const running = new Set<string>();
  async function load(request: MetricsRequest, signal: AbortSignal): Promise<MetricsResult> {
    const grant = await resolve(identityOf(request), request.provider, signal);
    if (signal.aborted) return fail("cancelled");
    const error = denied(request, grant);
    if (!grant || error) return fail(error ?? "disconnected");
    const { connectionId, resourceId, expiresAt, timeZone } = grant;
    const period = completedPeriod(request.days, Date.now(), timeZone);
    const result = await readProvider(transport, request.provider,
      { ...identityOf(request), connectionId, resourceId, expiresAt, timeZone }, period, signal);
    if (signal.aborted) return fail("cancelled");
    const current = await resolve(identityOf(request), request.provider, signal);
    const failure = denied(request, current);
    if (!current || failure) return fail(failure ?? "disconnected");
    if (current.connectionId !== connectionId || current.resourceId !== resourceId ||
        current.expiresAt !== expiresAt || current.timeZone !== timeZone) return fail("permission");
    if (!result) return fail("unavailable");
    if ("reason" in result) return result;
    return { ok: true, source: "connected", provider: request.provider, period, timeZone, observedAt: Date.now(), totals: result };
  }
  return async (input, signal) => {
    if (signal.aborted) return fail("cancelled");
    if (!validRequest(input)) return fail("permission");
    const request: MetricsRequest = { ...identityOf(input), provider: input.provider, days: input.days, readOnly: true };
    const key = JSON.stringify([request.jobId, request.profileId, request.site, request.provider]);
    if (running.has(key)) return fail("unavailable");
    // 取得先が中止に応じない間も、同じ対象への二重要求を許可しない。
    const result = await boundedRead(async s => {
      running.add(key);
      try { return await load(request, s); }
      catch (error) { return transportFailure(error) ?? fail("unavailable"); }
      finally { running.delete(key); }
    }, signal, Infinity, nativeConfirmation);
    if ("reason" in result) return fail(result.reason === "timeout" ? "timeout" : "cancelled");
    return result.value;
  };
}

function dayValue(date: string) {
  const day = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) return NaN;
  return day;
}

export function manualReport(provider: Provider, period: Period, zone: string, data: unknown): MetricReport | undefined {
  const timeZone = timeZoneOf(zone);
  if (!providers.includes(provider) || !timeZone || !isRecord(data)) return;
  const { startDate, endDate } = period;
  const observedAt = Date.now();
  if (!(dayValue(startDate) <= dayValue(endDate)) || endDate > completedPeriod(7, observedAt, timeZone).endDate) return;
  const clean: Record<string, unknown> = {};
  for (const key of fields[provider]) {
    const value = data[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string") { clean[key] = value; continue; }
    const normalized = value.trim().normalize("NFKC");
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(normalized)) return;
    clean[key] = normalized.replaceAll(",", "");
  }
  const totals = metricTotals(provider, clean);
  if (totals && Object.keys(clean).length === Object.keys(totals).length) {
    return { ok: true, source: "manual", provider, period: { startDate, endDate }, timeZone, observedAt, totals };
  }
}

// UI を通る外部アダプターからも固定の集計以外の値は受け取らない。
export async function readApprovedMetrics(request: MetricsRequest, read: ReadMetrics | undefined, signal: AbortSignal,
  confirmationDeadline?: number): Promise<MetricsResult> {
  if (!read) return fail("disconnected");
  if (!validRequest(request)) return fail("permission");
  const started = Date.now();
  const result = await boundedRead(s => read({ ...identityOf(request), provider: request.provider, days: request.days, readOnly: true }, s),
    signal, confirmationDeadline, confirmationDeadline !== undefined);
  if (signal.aborted) return fail("cancelled");
  if ("reason" in result) return fail(result.reason === "timeout" || result.reason === "expired" ? result.reason : "unavailable");
  const data = result.value;
  if (isRecord(data) && data.ok === true && data.source === "connected" && data.provider === request.provider &&
      validTime(data.observedAt) && data.observedAt >= started && timeZoneOf(data.timeZone)) {
    const period = completedPeriod(request.days, data.observedAt, data.timeZone);
    if (data.period?.startDate !== period.startDate || data.period?.endDate !== period.endDate) return fail("timeZone");
    const totals = metricTotals(data.provider, data.totals);
    if (totals) return { ok: true, source: "connected", provider: request.provider, period,
      timeZone: data.timeZone, observedAt: data.observedAt, totals };
  }
  return transportFailure(data) ?? fail("unavailable");
}
