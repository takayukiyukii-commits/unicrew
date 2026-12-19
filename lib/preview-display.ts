// T3 Code 64fe9a63 packages/contracts/src/preview.ts と apps/web/src/browser/browserDefaults.ts
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { AppSettings } from "./types";

export const zoomLevels = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
] as const;
export type Zoom = (typeof zoomLevels)[number];
export const pageThemes = ["system", "light", "dark"] as const;
export type PageTheme = (typeof pageThemes)[number];
export const pageWidths = { fit: "100%", phone: 390, tablet: 768, desktop: 1280 } as const;
export type PageSize = keyof typeof pageWidths;

export type DisplaySettings = Pick<AppSettings, "previewZoom" | "previewTheme" | "previewWidth">;
export type PageDisplay = { size: PageSize; zoom: Zoom; theme: PageTheme; customWidth?: number };

export function pageSize(value: unknown): PageSize {
  return value === "phone" || value === "tablet" || value === "desktop" ? value : "fit";
}

export function pageZoom(value: unknown): Zoom {
  return zoomLevels.find((n) => n === value) ?? 1;
}

export function pageTheme(value: unknown): PageTheme {
  return value === "light" || value === "dark" ? value : "system";
}

export function pageDisplay(settings: DisplaySettings, here: Partial<PageDisplay> = {}): PageDisplay {
  return {
    size: pageSize(here.size ?? settings.previewWidth),
    zoom: pageZoom(here.zoom ?? settings.previewZoom),
    theme: pageTheme(here.theme ?? settings.previewTheme),
  };
}

export function zoomLabel(value: Zoom) {
  return Math.round(value * 100) + "%";
}
