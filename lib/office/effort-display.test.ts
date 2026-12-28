// @vitest-environment node
import { expect, it } from "vitest";
import { glyphHeight, resolveEffortGlyph } from "./effort-display";
import { levels, modelLabel, type ModelChoice, type ModelRow } from "./model-options";
import { plannedResets, applyResets } from "../settings-registry";
import { syncLiveSettings } from "../settings-store";
import type { AppSettings } from "../types";

const choice: ModelChoice = { model: "gpt-6.3-astra", effort: "high" };
const full: ModelRow = { id: choice.model, efforts: [...levels] };

it("端末で対応を確認したそのモデルの強さだけを棒で示す", () => {
  for (const mode of [undefined, null, true, "label", "wrong"]) {
    expect(resolveEffortGlyph(mode, choice, [full])).toBeNull();
  }
  for (const other of [null, { model: full.id }, { ...choice, effort: "max" }, { ...choice, effort: "ultra" }] as const) {
    expect(resolveEffortGlyph("bars", other, [full])).toBeNull();
  }
  for (const row of [
    { id: "claude-opus-5-5", efforts: full.efforts }, { ...full, efforts: ["low", "medium"] }, { ...full, efforts: ["high"] },
  ] satisfies ModelRow[]) expect(resolveEffortGlyph("bars", choice, [row])).toBeNull();
  expect(resolveEffortGlyph("bars", choice, [])).toBeNull();
  const glyph = resolveEffortGlyph("bars", choice, [{ ...full, efforts: ["xhigh", "high", "medium"] }])!;
  expect(glyph.bars.map((b) => b.filled)).toEqual([true, true, false]);
});

it("段階と棒の高さをそろえ、表示を変えてもモデル名と送信内容を保つ", () => {
  const same = structuredClone(full);
  const shown = ["low", "medium", "high", "xhigh", "persistent"] as const;
  for (const [i, effort] of shown.entries()) {
    const current = { ...choice, effort };
    const label = modelLabel(current);
    const { bars, width } = resolveEffortGlyph("bars", current, [full])!;
    expect(width).toBe(18);
    expect(bars).toHaveLength(5);
    expect(bars.filter((b) => b.filled)).toHaveLength(i + 1);
    for (const [j, bar] of bars.entries()) {
      expect(bar.height).toBeGreaterThan(bars[j - 1]?.height ?? 0);
      expect(bar.y + bar.height).toBe(glyphHeight - 2);
      expect(bar.x + 2).toBeLessThanOrEqual(width);
    }
    expect(current).toEqual({ ...choice, effort });
    expect(modelLabel(current)).toBe(label);
  }
  expect(full).toEqual(same);
});

it("表示だけを別窓と共有し、外観の初期化で文字表示に戻す", () => {
  const current = { effortDisplay: "bars" } as AppSettings;
  expect(syncLiveSettings({} as AppSettings, current).effortDisplay).toBe("bars");
  expect(applyResets(current, plannedResets(current, "appearance")).effortDisplay).toBeUndefined();
});
