import { failureOf, isRecord, makeInspectionResult, planInspection, sameScope, scopeOf, validScope, validTime } from "./boundary";
import { findings, hasPage } from "./report";
import type { InspectionRecord, InspectionScope, Observation } from "./types";

const storageKey = "unicrew.site-inspection.v1";
const maxHistory = 100;
const maxPerPage = 10;
const removedEvent = "unicrew:inspection-history-removed";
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

// 同じ画面には storage イベントが届かない。履歴の内容は渡さず、各画面の範囲で読み直す。
export function watchInspectionHistory(refresh: () => void) {
  const changed = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) refresh();
  };
  window.addEventListener(removedEvent, refresh);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(removedEvent, refresh);
    window.removeEventListener("storage", changed);
  };
}

function replaceAfterRemoval(store: Store, remaining: unknown[]) {
  store.setItem(storageKey, JSON.stringify(remaining));
  if (typeof window !== "undefined") window.dispatchEvent(new Event(removedEvent));
}

// 本人が設定で開いたときだけ使う。古い仕事を再開したり、新しい仕事に読み込むための経路にはしない。
export function savedInspectionHistory(store: Store = localStorage) {
  const snapshot = store.getItem(storageKey);
  let data: unknown;
  try { data = snapshot === null ? [] : JSON.parse(snapshot); }
  catch { data = null; }
  const raw: unknown[] | undefined = Array.isArray(data) && data.length <= maxHistory ? data : undefined;
  return {
    unreadable: !raw,
    rows: raw?.map(cleanRecord) ?? [],
    remove(target: number | "all", confirmed: boolean) {
      if (confirmed !== true) throw new Error("INSPECTION_CONFIRMATION_REQUIRED");
      if (target !== "all" && (!raw || !Number.isInteger(target) || target < 0 || target >= raw.length)) {
        throw new Error("INVALID_INSPECTION_INDEX");
      }
      // 確認中に新しい記録が入った場合、同じ位置や同じ件数でも消さない。
      if (store.getItem(storageKey) !== snapshot) throw new Error("INSPECTION_HISTORY_CHANGED");
      replaceAfterRemoval(store, target === "all" || !raw ? [] : raw.filter((_, i) => i !== target));
    },
  };
}

// 表示を確認した本人の操作からだけ呼ぶ。別の仕事の記録や設定は変えない。
export function clearJobHistory(scope: InspectionScope, confirmed: boolean, store: Store = localStorage): void {
  if (!validScope(scope) || confirmed !== true) throw new Error("INSPECTION_CONFIRMATION_REQUIRED");
  const remaining = stored(store).filter(r => !isRecord(r) || r.jobId !== scope.jobId);
  replaceAfterRemoval(store, remaining);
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
