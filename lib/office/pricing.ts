import { PROVIDER_LABELS } from "../types";
import { addTokenCounts, type TokenCounts, type UsageRow } from "./usage";

export const priceTargets = ["claude.opus", "claude.sonnet", "claude.haiku", "codex", "cursor", "gemini", "qwen"] as const;
export const priceFields = ["input", "output", "read", "write"] as const;
export type PriceTarget = typeof priceTargets[number];
export type PriceField = typeof priceFields[number];
type Rates = Partial<Record<PriceField, number>>;
export type Prices = Partial<Record<PriceTarget, Rates>>;
export const PRICE_KEY = "unicrew.prices.v1";
export const PRICE_CHANGE = "unicrew:prices";

export function parseRate(raw: string): number | null | false {
  const v = raw.trim();
  if (!v) return null;
  if (!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(v) || Number(v) > 1000000) return false;
  return Number(v);
}

export function parsePrices(raw: string | null): Prices | null {
  if (raw === null) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    for (const [target, rates] of Object.entries(value)) {
      if (!priceTargets.includes(target as PriceTarget) || !rates || typeof rates !== "object" || Array.isArray(rates)) return null;
      for (const [field, amount] of Object.entries(rates)) {
        if (!priceFields.includes(field as PriceField) || typeof amount !== "number" || parseRate(String(amount)) !== amount) return null;
      }
    }
    return value;
  } catch {
    return null;
  }
}

export async function updateRate(target: PriceTarget, field: PriceField, expected: number | undefined, text: string) {
  const amount = parseRate(text);
  if (amount === false) return "invalid";
  const write = () => {
    const rates = parsePrices(localStorage.getItem(PRICE_KEY));
    if (!rates || rates[target]?.[field] !== expected) return "changed" as const;
    const group = rates[target] ?? {};
    if (amount === null) delete group[field];
    else group[field] = amount;
    if (Object.keys(group).length) rates[target] = group;
    else delete rates[target];
    if (Object.keys(rates).length) localStorage.setItem(PRICE_KEY, JSON.stringify(rates));
    else localStorage.removeItem(PRICE_KEY);
    window.dispatchEvent(new Event(PRICE_CHANGE));
    return "saved" as const;
  };
  return navigator.locks ? navigator.locks.request(PRICE_KEY, write) : write();
}

/** 受け取った金額がない場合だけ、必要な単価がすべてそろった行を見積もる。 */
export function estimateCost(row: UsageRow, prices: Prices) {
  if (!row.cache || (!row.input && !row.output)) return null;
  const target = row.provider === "codex" || row.provider === "cursor" || row.provider === "gemini" || row.provider === "qwen" ? row.provider :
    row.provider === "claude" && row.model ? ("claude." + row.model) as PriceTarget : null;
  const alias = row.priceAs && priceTargets.includes(row.priceAs) && (row.selection || row.model) ? row.priceAs : undefined;
  const rates = alias ? prices[alias] : target && prices[target];
  if (!rates) return null;
  const units = { input: row.input - row.cache.read - row.cache.write, output: row.output, ...row.cache };
  let total = 0;
  for (const field of priceFields) {
    const n = units[field];
    if (!n) continue;
    const rate = rates[field];
    if (n < 0 || rate === undefined) return null;
    total += n * rate;
  }
  return total / 1000000;
}

export type UsageDay = TokenCounts & {
  day: string; provider?: UsageRow["provider"];
  reported: number | null; estimated: number | null; unknown: number;
};

export function usageDays(rows: UsageRow[] | undefined, now: number, days: number, prices: Prices) {
  const groups = new Map<string, UsageDay>();
  const start = now - days * 86400000;
  for (const row of rows ?? []) {
    if (row.at <= start || row.at > now) continue;
    const date = new Date(row.at);
    const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
    const key = day + "/" + (row.provider ?? "");
    const group = groups.get(key) ?? { day, provider: row.provider, input: 0, output: 0, reported: null, estimated: null, unknown: 0 };
    addTokenCounts(group, row);
    if (row.usd !== null) group.reported = (group.reported ?? 0) + row.usd;
    else {
      const estimate = estimateCost(row, prices);
      if (estimate === null) group.unknown++;
      else group.estimated = (group.estimated ?? 0) + estimate;
    }
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.day.localeCompare(a.day) || (a.provider ?? "").localeCompare(b.provider ?? ""));
}

/** 画面に出す期間の合計。AI が知らせた費用と、手入力の単価による見積もりは分ける。 */
export function usageSummary(rows: UsageRow[], now: number, days: number, prices: Prices, provider = "") {
  const daily = usageDays(rows, now, days, prices);
  // 短い期間で該当なしになっても、選んだ AI を勝手に全体へ戻さない。
  const names = new Set(rows.filter((r) => r.at > now - Math.max(90, days) * 86400000 && r.at <= now)
    .map((row) => row.provider ?? "unknown"));
  // 別の窓で該当の会話がなくなった場合も、他の AI の金額に置き換えない。
  if (provider === "unknown") names.add(provider);
  else if (Object.hasOwn(PROVIDER_LABELS, provider)) names.add(provider as keyof typeof PROVIDER_LABELS);
  const providers = [...names].sort();
  const selected = providers.find((id) => id === provider) ?? "";
  const total: Omit<UsageDay, "day" | "provider"> = { input: 0, output: 0, reported: null, estimated: null, unknown: 0 };
  let hasRows = false;
  for (const d of daily) {
    if (selected && selected !== (d.provider ?? "unknown")) continue;
    hasRows = true;
    addTokenCounts(total, d);
    if (d.reported !== null) total.reported = (total.reported ?? 0) + d.reported;
    if (d.estimated !== null) total.estimated = (total.estimated ?? 0) + d.estimated;
    total.unknown += d.unknown;
  }
  return { providers, selected, total: hasRows ? total : null };
}

export function showUsd(value: number) {
  return value > 0 && value < 0.000001 ? "< $0.000001" : "$" + value.toFixed(6).replace(/(\.\d{2}.*?)0+$/, "$1");
}
