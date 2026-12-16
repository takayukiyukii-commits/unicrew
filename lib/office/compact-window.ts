/** UNICREW から指定するときだけ、Claude Code の引数に入れる。 */
export const COMPACT_WINDOWS = ["auto", "100000", "150000", "200000", "300000", "500000"] as const;
export type CompactWindow = typeof COMPACT_WINDOWS[number];

export function isCompactWindow(value: unknown): value is CompactWindow {
  return COMPACT_WINDOWS.some((window) => value === window);
}

export function compactWindowFor(provider: string, value: unknown) {
  if (provider !== "claude" || value === undefined) return undefined;
  // 前の版や別の画面が保存した未知の指定で、起動の設定を勝手に変えない。
  if (!isCompactWindow(value)) throw new Error("COMPACT_UNAVAILABLE");
  return value;
}
