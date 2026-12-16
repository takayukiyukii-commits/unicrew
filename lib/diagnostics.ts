export interface Resources {
  cpu_percent: number | null;
  memory_percent: number | null;
  free_bytes: number | null;
}

const GIB = 1024 ** 3;
const valid = (n: number | null, upper: number): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= upper;

// 受け取ったオブジェクトをそのままコピーしない。表示・コピーする項目をここで固定する。
export function resourceReport(data: Resources, version: string, locale: "ja" | "en") {
  const cpu = valid(data.cpu_percent, 100) ? data.cpu_percent : null;
  const memory = valid(data.memory_percent, 100) ? data.memory_percent : null;
  const free = valid(data.free_bytes, Number.MAX_SAFE_INTEGER) ? data.free_bytes : null;
  const percent = (n: number | null) => n === null ? "—" : n + "%";
  const snapshot = [
    "UNICREW " + (/^\d+\.\d+\.\d+$/.test(version) ? version : "—"),
    "CPU  " + percent(cpu),
    (locale === "ja" ? "メモリ使用率  " : "Memory used  ") + percent(memory),
    (locale === "ja" ? "保存先の空き  " : "Free on app data drive  ") +
      (free === null ? "—" : (free / GIB).toFixed(2) + " GiB"),
  ].join("\n");
  return {
    snapshot,
    missing: cpu === null || memory === null || free === null,
    busy: cpu !== null && cpu >= 90,
    pressure: memory !== null && memory >= 90,
    low: free !== null && free < 2 * GIB,
  };
}
