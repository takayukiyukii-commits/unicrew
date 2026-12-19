import type { CliVersions } from "./tauri";
import { providerInfo, type ProviderAssessment, type ProviderId } from "./provider-registry";

type Capacity = "memory" | "disk";
const hour = 60 * 60 * 1000;

export class PressureHistory {
  private state = { memory: { count:0, last:-Infinity }, disk: { count:0, last:-Infinity } };

  measure(data: unknown, at: number) {
    const o = data !== null && typeof data === "object" ? data as Record<string,unknown> : {};
    const warnings: Capacity[] = [];
    let pending = false;
    for (const kind of ["memory","disk"] as const) {
      const row = this.state[kind];
      if (o[kind] !== true) {
        row.count = 0;
        continue;
      }
      row.count++;
      if (row.count === 1) pending = true;
      else if (at - row.last >= hour) {
        warnings.push(kind);
        row.last = at;
      }
    }
    return { warnings, pending };
  }
}

type Update = { id: ProviderId; current: string; latest?: string; name: string };
const semver = (s: unknown): s is string => typeof s === "string" && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(s);

export function availableUpdates(versions: CliVersions | null): Update[] {
  return (["claude","codex"] as const).flatMap((id) => {
    const info = versions?.[id];
    if (!info || info.update_available !== true || !semver(info.current) || !semver(info.latest)) return [];
    const current = info.current.split(".").map(Number);
    const latest = info.latest.split(".").map(Number);
    const first = current.findIndex((n,i) => n !== latest[i]);
    if (first < 0 || current[first] >= latest[first]) return [];
    return [{id,name:providerInfo(id).name,current:info.current,latest:info.latest}];
  });
}

// すでに行う接続確認の結果を使う。版の注意表示のために別のCLIは起動しない。
const observed = new Map<ProviderId,Update>();
export function observeVersion(info: ProviderAssessment) {
  if (info.state === "unknown") return;
  if (semver(info.version) && (info.state === "bad_version" || info.state === "too_old" || info.outdatedFeatures?.length)) {
    observed.set(info.id, { id:info.id, current:info.version, name:providerInfo(info.id).name });
  } else observed.delete(info.id);
}
export function takeVersionWarnings() {
  const rows = Array.from(observed.values());
  observed.clear();
  return rows;
}

export function claimVersionCheck(storage: Pick<Storage,"getItem"|"setItem">, now: number) {
  const key = "unicrew.cliCheckAt.v1";
  try {
    const before = Number(storage.getItem(key));
    if (before > 0 && before <= now && now - before < hour * 24) return false;
    storage.setItem(key,String(now));
    return true;
  } catch (error) {
    console.warn("更新確認の時刻を記録できなかったため、自動問い合わせを見送りました。",error);
    return false;
  }
}
