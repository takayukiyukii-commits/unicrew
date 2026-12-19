// T3 Code 64fe9a63 apps/web/src/components/chat/EffortGlyph.tsx から移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { levels, type ModelChoice, type ModelRow } from "./model-options";

export type EffortDisplay = "label" | "bars";

const named = new Set(["max", "ultra"]);
const maxBars = 7;
const baselineInset = 2;
export const glyphHeight = 14;

/** 選べる段階だけで目盛りを作る。未指定、特別な名前、対応が確認できない値は文字で残す。 */
export function resolveEffortGlyph(mode: unknown, choice: ModelChoice | null, rows: readonly ModelRow[]) {
  const current = choice?.effort;
  if (mode !== "bars" || !current || named.has(current)) return null;
  const row = rows.find((item) => item.id === choice.model);
  if (!row) return null;
  const scale: ModelRow["efforts"] = levels.filter((id) => !named.has(id) && row.efforts.includes(id));
  const filled = scale.indexOf(current) + 1;
  if (!filled || scale.length < 2 || scale.length > maxBars) return null;
  const count = scale.length;
  const maxBar = glyphHeight - baselineInset;
  const step = Math.max(1, Math.round(maxBar / 2 / (count - 1)));
  const bars = Array.from({ length: count }, (_, i) => {
    const y = (count - 1 - i) * step;
    return { x: i * 4, y, height: maxBar - y, filled: i < filled };
  });
  return { width: 4 * count - 2, bars };
}
