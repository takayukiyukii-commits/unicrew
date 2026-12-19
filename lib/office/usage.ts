import { retained, selectedModel, type Retention } from "./usage-policy";
import { validProfile } from "./cli-profile";
import { connectedClaude, isExtraModel } from "./model-options";
import { PROVIDER_LABELS, type ModelId, type Provider } from "../types";

/** この会社のチャットで受け取った数字だけを保存する。本文・認証情報は含めない。 */
export type LimitWindow = "five_hour" | "seven_day";
export type LimitSource = "claude" | "codex";
// 以前の版が出所を付けずに保存したのは Claude の通知だけ。
export type Limit = { source?: LimitSource; cliProfile?: string; window: LimitWindow; utilization: number; resetsAt: number; at: number };
export type TokenCounts = { input: number; output: number; unsplit?: number };
export type UsageRow = TokenCounts & {
  at: number; usd: number | null;
  provider?: Provider;
  model?: ModelId;
  selection?: string;
  /** 手元の集計だけで使用。保存済みの明細からは読み込まない。 */
  priceAs?: import("./pricing").PriceTarget;
  // 入力の合計に含まれる再利用分と新しく保存した分。内訳を受け取れなければ空欄。
  cache?: { read: number; write: number };
};
const DAY = 86400000;
const MAX_ROWS = 5000;
const count = (n: unknown): number => Number.isSafeInteger(n) && Number(n) >= 0 ? Number(n) : 0;
const cost = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;

export function addTokenCounts(target: TokenCounts, row: TokenCounts) {
  target.input += row.input;
  target.output += row.output;
  if (row.unsplit) target.unsplit = (target.unsplit ?? 0) + row.unsplit;
}

const acp = new Set<Provider>(["fx", "goose", "opencode", "kiro", "qwen", "kimi", "grok", "codex-acp", "antigravity", "gemini", "cursor"]);
type UsageDetail = Pick<UsageRow, "provider" | "model" | "selection" | "cache" | "unsplit">;

export function resultTokens(value: unknown) {
  const u = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    input: count(u.input_tokens) + count(u.cache_read_input_tokens) + count(u.cache_creation_input_tokens),
    output: count(u.output_tokens),
  };
}

function validCount(n: unknown): n is number {
  return Number.isSafeInteger(n) && Number(n) >= 0;
}

function source(provider: unknown, model: unknown): Pick<UsageRow, "provider" | "model"> {
  if (typeof provider !== "string" || !Object.hasOwn(PROVIDER_LABELS, provider)) return {};
  if (provider === "claude" && (model === "opus" || model === "sonnet" || model === "haiku")) return { provider, model };
  return { provider: provider as Provider };
}

export function usageDetail(who: Pick<import("./types").Staff, "provider" | "model" | "modelChoice">, raw: unknown, input: number, output: number) {
  const model = who.modelChoice?.model;
  const detail: UsageDetail = source(who.provider, connectedClaude(model) ? model.slice(5) :
    model === "claude-fable-5-2" || isExtraModel(model) ? undefined : who.model);
  const selected = selectedModel(who.provider,model);
  if (selected && selected !== detail.model) detail.selection = selected;
  const u = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  // 途中の集計や入出力があるとき、合計を重ねて数えない。
  if (!input && !output && acp.has(who.provider) && count(u.unsplit_tokens)) {
    detail.unsplit = count(u.unsplit_tokens);
  }
  if (!validCount(u.input_tokens) || u.output_tokens !== output || !validCount(output)) return detail;
  if (who.provider === "claude" || who.provider === "pi") {
    const read = u.cache_read_input_tokens;
    const write = u.cache_creation_input_tokens;
    if (validCount(read) && validCount(write) && u.input_tokens + read + write === input) detail.cache = { read, write };
  } else if (who.provider === "muse" || who.provider === "codex" || who.provider === "gemini" || who.provider === "qwen") {
    // 再利用分は入力の内数。合計にもう一度足さない。
    const read = u.cached_input_tokens;
    if (validCount(read) && read <= input && u.input_tokens === input) detail.cache = { read, write: 0 };
  } else if (who.provider === "cursor") {
    // Cursor では読み出しと新しい保存の両方が入力合計に含まれる。
    const read = u.cached_input_tokens;
    const write = u.cache_write_tokens;
    if (validCount(read) && validCount(write) && read + write <= input && u.input_tokens === input) {
      detail.cache = { read, write };
    }
  }
  return detail;
}

export function appendUsage(rows: UsageRow[] = [], at: number, input: number, output: number, reported: unknown,
  detail: UsageDetail = {}, keep: Retention = 90) {
  const usd = cost(reported);
  if (!input && !output && !detail.unsplit && usd === null) return rows;
  return [...retained(rows, at, keep), { at, input, output, usd, ...detail }].slice(-MAX_ROWS);
}

export function recentUsage(rows: UsageRow[] = [], now: number, days: number) {
  const sum: TokenCounts & { usd: number | null } = { input: 0, output: 0, usd: null };
  for (const row of rows) {
    if (row.at <= now - days * DAY || row.at > now) continue;
    addTokenCounts(sum, row);
    if (row.usd !== null) sum.usd = (sum.usd ?? 0) + row.usd;
  }
  return sum;
}

export function readHistory(rows: unknown): UsageRow[] {
  if (!Array.isArray(rows)) return [];
  return rows.slice(-MAX_ROWS).flatMap((r) => {
    if (!r || !count(r.at) || !Number.isFinite(new Date(r.at).getTime())) return [];
    const row: UsageRow = { at: r.at, input: count(r.input), output: count(r.output), usd: cost(r.usd),
      ...source(r.provider, r.model) };
    const selected = selectedModel(row.provider,r.selection);
    if (selected && selected !== row.model) row.selection = selected;
    if (row.provider && acp.has(row.provider) && r.input === 0 && r.output === 0 && count(r.unsplit)) {
      row.unsplit = count(r.unsplit);
    }
    const c = r.cache;
    if (c && validCount(r.input) && validCount(r.output) && validCount(c.read) && validCount(c.write) &&
        c.read + c.write <= row.input) row.cache = { read: c.read, write: c.write };
    return [row];
  });
}

export function readLimits(value: unknown): Limit[] {
  if (!Array.isArray(value)) return [];
  const latest = new Map<string, Limit>();
  for (const l of value) {
    if (!l || (l.source !== undefined && l.source !== "codex" && l.source !== "claude") ||
        (l.cliProfile !== undefined && !validProfile(l.cliProfile)) ||
        (l.window !== "five_hour" && l.window !== "seven_day") ||
        !Number.isFinite(l.utilization) || l.utilization < 0 || l.utilization > 1 ||
        !count(l.at) || !count(l.resetsAt) || l.at >= l.resetsAt ||
        l.resetsAt - l.at > (l.window === "five_hour" ? 300 : 10080) * 60000 + 60000) continue;
    // 既定の接続と登録した接続の利用枠を混ぜない。氏名や CLI の出力は保存しない。
    const key = [l.source ?? "claude", l.cliProfile ?? "", l.window].join(".");
    if ((latest.get(key)?.at ?? 0) > l.at) continue;
    const limit: Limit = { window: l.window, utilization: l.utilization, resetsAt: l.resetsAt, at: l.at };
    if (l.source) limit.source = l.source;
    if (l.cliProfile !== undefined) limit.cliProfile = l.cliProfile;
    latest.set(key, limit);
  }
  return [...latest.values()].slice(-68);
}
