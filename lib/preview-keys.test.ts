import { expect, it } from "vitest";
import { zoomLevels } from "./preview-display";
import { checkBindings, defaultBindings, matchShortcut, shortcutFor, type Binding } from "./shortcuts";
import { previewKeys, repeats, resolvePreviewKey, stepZoom } from "./preview-keys";

it("拡大、縮小、等倍を同じ一覧で移る。端で折り返さない", () => {
  expect(stepZoom(0.25, "previewOut")).toBe(0.25);
  expect(stepZoom(5, "previewIn")).toBe(5);
  for (const [index, zoom] of zoomLevels.entries()) {
    expect(stepZoom(zoom, "previewReset")).toBe(1);
    if (index > 0) expect(stepZoom(zoom, "previewOut")).toBe(zoomLevels[index - 1]);
    if (index + 1 < zoomLevels.length) expect(stepZoom(zoom, "previewIn")).toBe(zoomLevels[index + 1]);
  }
  expect(repeats("previewIn")).toBe(true);
  expect(repeats("previewReload")).toBe(false);
  expect(repeats("previewFind")).toBe(false);
});

it("同じ検索キーでもページではページだけに届ける。＋、＝、−、0と日英の配列に対応", () => {
  for (const system of ["pc", "mac"] as const) {
    const base = defaultBindings(system);
    expect(checkBindings(base, system)).toBeNull();
    const event = (key: string, extra?: KeyboardEventInit) => new KeyboardEvent("keydown", {
      key, ctrlKey: system === "pc", metaKey: system === "mac", ...extra,
    });
    for (const [key, action] of [["+", "previewIn"], ["=", "previewIn"], ["-", "previewOut"],
      ["0", "previewReset"], ["F", "previewFind"], ["r", "previewReload"], ["l", "previewAddress"]]) {
      expect(matchShortcut(base, event(key), "preview", system)).toBe(action);
      expect(matchShortcut(base, event(key), "office", system)).not.toBe(action);
      expect(matchShortcut(base, event(key), "terminal", system)).toBeUndefined();
    }
    expect(matchShortcut(base, event("f"), "office", system)).toBe("threadFind");
    expect(matchShortcut(base, event("+", { shiftKey: true }), "preview", system)).toBe("previewIn");
    expect(matchShortcut(base, event("=", { shiftKey: true }), "preview", system)).toBe("previewIn");
    expect(matchShortcut(base, event("-", { altKey: true }), "preview", system)).toBeUndefined();
    expect(matchShortcut(base, event("f", { isComposing: true }), "preview", system)).toBeUndefined();
    expect(previewKeys(base)).toHaveLength(6);
    expect(resolvePreviewKey(base, event("f"), system)).toBe("previewFind");
    for (const removed of ["f", "r", "l", "=", "+", "-", "0"]) {
      expect(resolvePreviewKey([], event(removed), system)).toBe("removed");
    }
    expect(resolvePreviewKey([], event("c"), system)).toBeUndefined();
    expect(resolvePreviewKey([], event("v"), system)).toBeUndefined();
  }
});

it("登録するのはページの操作だけ。編集や終了のキー、同じ場所での重複、ほかの画面での有効化を拒む", () => {
  const list: Binding[] = [{ when: "preview", action: "previewAddress", key: "Ctrl+Shift+H" }];
  const bound = list[0];
  const pc = defaultBindings("pc");
  expect(checkBindings(list, "pc")).toBeNull();
  expect(shortcutFor(list, "previewAddress", "preview")).toBe(bound.key);
  expect(previewKeys([...list, ...pc.filter((b) => b.when !== "preview")])).toEqual([{ action: bound.action, key: bound.key }]);
  for (const key of ["Ctrl+Q", "Ctrl+Shift+C", "Ctrl+C", "Ctrl+V", "Ctrl+F", "Ctrl+Shift+ArrowUp", "F6"]) {
    expect(checkBindings([{ ...bound, key }], "pc")).not.toBeNull();
  }
  expect(checkBindings([{ ...bound, when: "all" }], "pc")).not.toBeNull();
  expect(checkBindings([{ ...bound, action: "new" }], "pc")).not.toBeNull();
  expect(checkBindings([...list, { ...bound, action: "previewReset" }], "pc")?.reason).toBe("conflict");
  expect(previewKeys([])).toEqual([]);
});
