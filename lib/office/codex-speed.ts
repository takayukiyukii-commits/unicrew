/** Codex の速さ。UNICREW から指定するときだけ `-c service_tier` を渡す（src-tauri/src/model_catalog.rs でも照合）。 */
export const CODEX_SPEEDS = ["fast", "standard"] as const;
export type CodexSpeed = typeof CODEX_SPEEDS[number];
export type ServiceTier = "priority" | "default";

export function isCodexSpeed(value: unknown): value is CodexSpeed {
  return CODEX_SPEEDS.some((speed) => value === speed);
}

export function serviceTierFor(provider: string, value: unknown): ServiceTier | undefined {
  if (provider !== "codex" || value === undefined) return undefined;
  // 前の版や別の画面が保存した未知の指定で、利用枠の使い方を勝手に変えない。
  if (!isCodexSpeed(value)) throw new Error("MODEL_UNSUPPORTED");
  return value === "fast" ? "priority" : "default";
}
