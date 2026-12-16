// T3 Code 64fe9a63 apps/web/src/appearanceContrast.ts と packages/contracts/src/settings.ts より。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export const surfaceControls = {
  appearanceContrast: { min: 50, regular: 100, max: 200, step: 5 },
  // これまで背景が不透明だったため、透け具合を明示して変えたときだけ適用する。
  glassOpacity: { min: 40, regular: 100, max: 100, step: 5 },
  panelAnimationDurationMs: { min: 0, regular: 0, max: 400, step: 20 },
} as const;
export type SurfaceKey = keyof typeof surfaceControls;
export type SurfaceSettings = Partial<Record<SurfaceKey, number>>;

export function surfaceValue(key: SurfaceKey, value: unknown) {
  const { min, max, regular, step } = surfaceControls[key];
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value / step) * step)) : regular;
}

export function applySurfaces(root: HTMLElement, settings: SurfaceSettings) {
  const contrast = surfaceValue("appearanceContrast", settings.appearanceContrast);
  const opacity = surfaceValue("glassOpacity", settings.glassOpacity);
  const duration = surfaceValue("panelAnimationDurationMs", settings.panelAnimationDurationMs);
  root.style.setProperty("--appearance-contrast-base", `${Math.min(contrast, 100)}%`);
  root.style.setProperty("--appearance-contrast-boost", `${Math.max(contrast - 100, 0)}%`);
  root.style.setProperty("--appearance-contrast-border-boost", `${Math.max(contrast - 100, 0) / 4}%`);
  root.style.setProperty("--glass-opacity", `${opacity}%`);
  root.style.setProperty("--panel-duration", `${duration}ms`);
  root.dataset.toned = String(contrast !== 100);
  root.dataset.glass = String(opacity < 100);
  root.dataset.movePanels = String(duration > 0);
}
