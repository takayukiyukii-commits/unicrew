// T3 Code 64fe9a63 packages/shared/src/keybindings.ts と
// apps/web/src/components/preview/PreviewView.tsx の表示枠からのキー操作を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { zoomLevels, type Zoom } from "./preview-display";
import { defaultBindings, isPreviewAction, matchShortcut, type Binding, type PreviewAction, type ShortcutSystem } from "./shortcuts";

export type PreviewKey = { key: string; action: PreviewAction };
export function previewKeys(bindings: Binding[]): PreviewKey[] {
  return bindings.flatMap(({ when, key, action }) =>
    when === "preview" && isPreviewAction(action) ? [{ key, action }] : []);
}

// 設定で外した元のキーはアプリ本体の再読み込みや拡大に渡さない。
const standard = { mac: defaultBindings("mac"), pc: defaultBindings("pc") };
export function resolvePreviewKey(bindings: Binding[], event: KeyboardEvent, system: ShortcutSystem) {
  const action = matchShortcut(bindings, event, "preview", system);
  if (action && isPreviewAction(action)) return action;
  return matchShortcut(standard[system], event, "preview", system) ? "removed" : undefined;
}

export function stepZoom(zoom: Zoom, action: "previewIn" | "previewOut" | "previewReset") {
  if (action === "previewReset") return 1;
  const index = zoomLevels.indexOf(zoom);
  return zoomLevels[index + (action === "previewIn" ? 1 : -1)] ?? zoom;
}

export function repeats(action: PreviewAction) {
  return action === "previewIn" || action === "previewOut";
}
