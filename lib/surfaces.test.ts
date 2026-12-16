import { describe, expect, it } from "vitest";
import { applySurfaces, surfaceValue } from "./surfaces";
import { applyResets, plannedResets } from "./settings-registry";
import { syncLiveSettings } from "./settings-store";
import type { AppSettings } from "./types";

describe("濃さ・透け具合・動き", () => {
  it("壊れた値を持ち込まず、移動時間・濃さ・不透明度を選べる範囲に収める", () => {
    for (const [id, min, normal, max] of [
      ["appearanceContrast", 50, 100, 200],
      ["glassOpacity", 40, 100, 100],
      ["panelAnimationDurationMs", 0, 0, 400],
    ] as const) {
      for (const value of [null, {}, true, NaN, Infinity, undefined, "20%"]) expect(surfaceValue(id, value)).toBe(normal);
      expect(surfaceValue(id, -100)).toBe(min);
      expect(surfaceValue(id, 1000)).toBe(max);
    }
    expect(surfaceValue("panelAnimationDurationMs", 51)).toBe(60);
    expect(surfaceValue("glassOpacity", 68)).toBe(70);
  });

  it("100%より下は面を薄く、上は文字と境界を濃くする。個別に戻せる", () => {
    const root = document.createElement("div");
    const get = (name: string) => root.style.getPropertyValue("--appearance-contrast-" + name);
    applySurfaces(root, { appearanceContrast: 60, glassOpacity: 55, panelAnimationDurationMs: 140 });
    expect([get("base"), get("boost"), get("border-boost")]).toEqual(["60%", "0%", "0%"]);
    expect(root.style.getPropertyValue("--glass-opacity")).toBe("55%");
    expect(root.style.getPropertyValue("--panel-duration")).toBe("140ms");
    expect(root.dataset).toMatchObject({ toned: "true", glass: "true", movePanels: "true" });
    applySurfaces(root, { appearanceContrast: 180 });
    expect([get("base"), get("boost"), get("border-boost")]).toEqual(["100%", "80%", "20%"]);
    expect(root.dataset).toMatchObject({ toned: "true", glass: "false", movePanels: "false" });
    applySurfaces(root, {});
    expect(root.dataset.toned).toBe("false");
    expect(root.style.getPropertyValue("--glass-opacity")).toBe("100%");
    expect(root.style.getPropertyValue("--panel-duration")).toBe("0ms");
  });

  it("別窓と同期でき、動きだけを戻して配色と透け具合を保つ", () => {
    const base: AppSettings = { showActivity: false, authMode: "subscription", appearance: { preset: "dark" } };
    const a = { ...base, appearanceContrast: 120, glassOpacity: 65, panelAnimationDurationMs: 80 };
    expect(syncLiveSettings(base, a)).toEqual(a);
    const items = plannedResets(a, "appearance");
    const next = applyResets(a, items.filter((d) => d.id === "panelAnimationDurationMs"));
    expect(next).toEqual({ ...base, appearanceContrast: 120, glassOpacity: 65 });
  });
});
