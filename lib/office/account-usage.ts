/** 契約の残りを、公式 CLI に聞ける AI。 */
export const QUOTA_PROVIDERS = ["claude", "codex", "antigravity"] as const;
export type QuotaProvider = typeof QUOTA_PROVIDERS[number];
export const quotaProvider = (provider: unknown): provider is QuotaProvider =>
  QUOTA_PROVIDERS.some((id) => id === provider);

/** 1つの枠の残り（0〜100）。name＝一部のモデルだけの枠に会社が付けた名前、extra＝枠を使い切った後に追加で払う分の上限。 */
export type Reading = { remaining: number; minutes?: number; resetsAt?: number; name?: string; extra?: true };

const YEAR = 527_040;
const text = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= 80;

/** CLI の答えを確かめて読む。日時か量のおかしい物が混ざっていたら、全部を残量として出さない。 */
export function readQuota(input: unknown, now: number): Reading[] {
  if (!Array.isArray(input) || input.length > 48) throw Error("QUOTA_UNAVAILABLE");
  const rows = input.flatMap((item): Reading[] => {
    if (!item || typeof item !== "object") throw Error("QUOTA_UNAVAILABLE");
    const { remaining, minutes, resetsAt, name, extra } = item;
    if (!Number.isFinite(remaining) || remaining < 0 || remaining > 100 ||
        (minutes !== undefined && (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > YEAR)) ||
        (resetsAt !== undefined && (!Number.isSafeInteger(resetsAt) || resetsAt > now + ((minutes ?? YEAR) + 1) * 60_000)) ||
        (name !== undefined && !text(name)) || (extra !== undefined && extra !== true)) {
      throw Error("QUOTA_UNAVAILABLE");
    }
    // 聞いている間に次の期間へ移った枠は、前の期間の残りなので出さない
    if (resetsAt !== undefined && resetsAt <= now) return [];
    return [{ remaining, ...(minutes && { minutes }), ...(resetsAt && { resetsAt }), ...(name && { name }), ...(extra && { extra }) }];
  });
  if (!rows.length) throw Error("QUOTA_UNAVAILABLE");
  return rows;
}

/** 期間の進み方に比べて、使い方が何ポイント速いか（遅ければ負）。 */
export function quotaProgress(row: Reading, at: number) {
  if (!row.minutes || !row.resetsAt || row.resetsAt <= at) return;
  const elapsed = Math.max(0, 1 - (row.resetsAt - at) / (row.minutes * 60_000));
  return Math.round(100 - row.remaining - elapsed * 100);
}
