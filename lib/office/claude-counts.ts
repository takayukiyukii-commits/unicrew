import { resultTokens } from "./usage";

// 入力、キャッシュ作成、再利用、出力。思考は出力に含まれる。
type Counts = [number, number, number, number];
export type ClaudeBaseline = { id: string; counts: Counts | null; usd: number | null };
const zero: Counts = [0, 0, 0, 0];
const amount = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

function parseCounts(value: unknown): Counts | null {
  if (!Array.isArray(value) || value.length !== 4 ||
      !value.every(n => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isSafeInteger(value[0] + value[1] + value[2])) return null;
  return [value[0], value[1], value[2], value[3]];
}

export function readClaudeBaseline(value: unknown): ClaudeBaseline | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !/^[a-zA-Z0-9_.-]{1,512}$/.test(row.id)) return;
  return { id: row.id, counts: parseCounts(row.counts), usd: amount(row.usd) };
}

/** 1回の返事には担当自身の使用量が付く。別に届く全担当の累計は同じ会話での増分だけ使う。 */
export function claudeCounts(id: string | null, previous: ClaudeBaseline | undefined, raw: unknown, cost: unknown) {
  if (!raw || typeof raw !== "object") return;
  const mark = (raw as Record<string, unknown>).claudeTotals;
  if (!mark || typeof mark !== "object" || !("fresh" in mark) || typeof mark.fresh !== "boolean") return;
  const now = parseCounts("counts" in mark ? mark.counts : null);
  const usd = amount(cost);
  const next = readClaudeBaseline({ id, counts: now, usd });
  const previousHere = id && previous?.id === id ? previous : undefined;
  const base = mark.fresh ? zero : previousHere?.counts;
  const oldUsd = mark.fresh ? 0 : previousHere?.usd;
  // 再開での繰越、不明、カウンターのリセットを区別できない分は推測しない。
  const delta = now && base ? now.map((n, i) => n - base[i]) : null;
  const main = resultTokens(raw);
  const all = delta ? delta[0] + delta[1] + delta[2] : 0;
  const invalid = delta && (delta.some(n => n < 0) || all < main.input || delta[3] < main.output);
  const reported = !invalid && oldUsd != null && usd !== null && usd >= oldUsd ? usd - oldUsd : null;
  if (!delta || invalid) return { next, reported, raw, extra: false };
  const extra = all > main.input || delta[3] > main.output;
  return { next, reported, extra, raw: {
    input_tokens: delta[0], cache_creation_input_tokens: delta[1],
    cache_read_input_tokens: delta[2], output_tokens: delta[3],
  } };
}
