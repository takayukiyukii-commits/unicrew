import type { JobUsage } from "./types";

export const tokenBudgets = [10000, 25000, 50000, 100000, 250000, 500000, 1000000] as const;

export function validBudget(value: unknown): value is number {
  return tokenBudgets.some((n) => n === value);
}

export function totalTokens(usage: Pick<JobUsage, "inputTokens" | "outputTokens" | "unsplitTokens">) {
  return usage.inputTokens + usage.outputTokens + (usage.unsplitTokens ?? 0);
}

export function reachedBudget(usage: JobUsage) {
  return validBudget(usage.tokenBudget) && totalTokens(usage) >= usage.tokenBudget;
}
