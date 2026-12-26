import {
  failureOf, isRecord, makeInspectionResult, planInspection, sameScope, scopeOf, validTime,
} from "./boundary";
import type {
  CheckPermission, Failure, InspectPage, InspectionRecord, InspectionRequest, InspectionResult, InspectionScope,
} from "./types";

// 中止や期限切れ後に遅れて届いた結果を次の仕事に使わない。
// 取得側が中止に対応していなくても、呼び出し元は先に停止できる。
export async function boundedRead<T>(
  read: (signal: AbortSignal) => Promise<T>, signal: AbortSignal, expiresAt = Infinity, nativeConfirmation = false,
): Promise<{ value: T } | { reason: Failure }> {
  if (signal.aborted) return { reason: "cancelled" };
  const child = new AbortController();
  const stop = () => child.abort();
  signal.addEventListener("abort", stop, { once: true });
  // 通常の取得は30秒のまま。本人の確認を待つ集計だけ、Rust側の90秒＋30秒を上限にする。
  const timer = setTimeout(stop, Math.max(0, Math.min(nativeConfirmation ? 120_000 : 30_000, expiresAt - Date.now())));
  try {
    return await Promise.race([
      new Promise<{ reason: Failure }>(resolve => child.signal.addEventListener("abort",
        () => resolve({ reason: signal.aborted ? "cancelled" : Date.now() >= expiresAt ? "expired" : "timeout" }), { once: true })),
      read(child.signal).then(value => ({ value })),
    ]);
  } catch {
    return { reason: "unavailable" };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

function readResult(request: InspectionRequest, value: InspectionResult, started: number): InspectionResult {
  if (!isRecord(value)) return { ok: false, reason: "unavailable" };
  if (value.ok !== true) return { ok: false, reason: failureOf(value.reason) };
  if (!sameScope(request, value) || value.url !== request.url || request.expiresAt !== value.expiresAt) return { ok: false, reason: "scope" };
  if (!validTime(value.observedAt) || value.observedAt < started - 5000) return { ok: false, reason: "unavailable" };
  return makeInspectionResult(request, value, value.observedAt);
}

export type InspectionPlan = {
  scope: InspectionScope;
  urls: readonly string[];
  inspect: InspectPage;
  checkPermission: CheckPermission;
  signal: AbortSignal;
  onProgress?: (current: number, total: number) => void;
};

function denied(request: InspectionRequest, checkPermission: CheckPermission): Failure | undefined {
  if (Date.now() >= request.expiresAt) return "expired";
  try {
    if (checkPermission({ ...request }) !== true) return "blocked";
  } catch { return "blocked"; }
}

export async function runInspection({ scope, urls, inspect, signal, onProgress, checkPermission }: InspectionPlan): Promise<InspectionRecord[]> {
  const requests = planInspection(scope, urls);
  if (!requests.length) throw new RangeError("INVALID_INSPECTION_SCOPE");
  const records: InspectionRecord[] = [];
  for (const request of requests) {
    if (signal.aborted) break;
    onProgress?.(records.length + 1, requests.length);
    const attemptedAt = Date.now();
    const before = denied(request, checkPermission);
    const response = before ? { reason: before } : await boundedRead(s => inspect({ ...request }, s), signal, request.expiresAt);
    const after = before ?? denied(request, checkPermission);
    const result: InspectionResult = signal.aborted ? { ok: false, reason: "cancelled" } :
      after ? { ok: false, reason: after } : "value" in response ? readResult(request, response.value, attemptedAt) :
        { ok: false, reason: response.reason };
    records.push(result.ok ? result :
      { ...scopeOf(request), url: request.url, attemptedAt, ok: false, reason: result.reason });
    // タブを再利用できる保証がない失敗の後は次の取得もしない。
    if (!result.ok && result.reason !== "unavailable") break;
    if (result.ok && result.status === 429) break;
  }
  return records;
}
