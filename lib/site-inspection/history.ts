import { failureOf, isRecord, makeInspectionResult, planInspection, sameScope, scopeOf, validScope, validTime } from "./boundary";
import { findings, hasPage } from "./report";
import type { InspectionRecord, InspectionScope, Observation } from "./types";

const storageKey = "unicrew.site-inspection.v1";
const maxHistory = 100;
const maxPerPage = 10;
type Store = Pick<Storage, "getItem" | "setItem">;

export function recordTime(record: InspectionRecord): number {
  return record.ok ? record.observedAt : record.attemptedAt;
}

function cleanRecord(raw: unknown): InspectionRecord | undefined {
  if (!isRecord(raw) || typeof raw.url !== "string" || typeof raw.jobId !== "string" ||
      typeof raw.site !== "string" || typeof raw.profileId !== "string") return;
  if (typeof raw.expiresAt !== "number") return;
  const scope = { jobId: raw.jobId, profileId: raw.profileId, site: raw.site, expiresAt: raw.expiresAt };
  const [request] = planInspection(scope, [raw.url]);
  if (!request || raw.url !== request.url) return;
  if (raw.ok === true && validTime(raw.observedAt)) {
    const result = makeInspectionResult(request, raw, raw.observedAt);
    if (result.ok) return result;
  }
  if (raw.ok === false && validTime(raw.attemptedAt)) {
    return { ...scope, ok: false, url: request.url, reason: failureOf(raw.reason), attemptedAt: raw.attemptedAt };
  }
}

function stored(store: Store): unknown[] {
  const text = store.getItem(storageKey);
  if (text === null) return [];
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value)) throw new Error("INVALID_INSPECTION_HISTORY");
  return value.slice(0, maxHistory);
}

// 保存したデータも読み出す度に照合。許可の根拠としては使わない。
export function inspectionHistory(scope: InspectionScope, store: Store = localStorage): InspectionRecord[] {
  if (!validScope(scope)) return [];
  return stored(store).map(cleanRecord).filter((r): r is InspectionRecord => !!r && sameScope(scope, r));
}

// 表示を確認した本人の操作からだけ呼ぶ。別の仕事の記録や設定は変えない。
export function clearJobHistory(scope: InspectionScope, confirmed: boolean, store: Store = localStorage): void {
  if (!validScope(scope) || confirmed !== true) throw new Error("INSPECTION_CONFIRMATION_REQUIRED");
  const remaining = stored(store).filter(r => !isRecord(r) || r.jobId !== scope.jobId);
  store.setItem(storageKey, JSON.stringify(remaining));
}

export function saveInspections(records: readonly InspectionRecord[], store: Store = localStorage): void {
  const clean = [...records, ...stored(store)].map(cleanRecord)
    .filter((r): r is InspectionRecord => !!r)
    .sort((a, b) => recordTime(b) - recordTime(a));
  const seen = new Map<string, number>();
  const limited = clean.filter(row => {
    const key = JSON.stringify([row.jobId, row.profileId, row.url]);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n < maxPerPage;
  }).slice(0, maxHistory);
  store.setItem(storageKey, JSON.stringify(limited));
}

export function previousInspection(current: InspectionRecord, records: readonly InspectionRecord[]): Observation | undefined {
  return records.filter((r): r is Observation => hasPage(r) &&
    r.url === current.url && sameScope(r, current) && r.observedAt < recordTime(current))
    .sort((a, b) => b.observedAt - a.observedAt)[0];
}

export function jobEvidence(scope: InspectionScope, records: readonly InspectionRecord[]) {
  if (!validScope(scope)) return [];
  return records.map(cleanRecord).filter((record): record is InspectionRecord => !!record && sameScope(record, scope))
    .map(record => ({
      ...scopeOf(record), url: record.url, at: recordTime(record), ok: hasPage(record),
      ...(record.ok ? { findings: findings(record), status: record.status, console: record.console, network: record.network } : { reason: record.reason }),
    }));
}
