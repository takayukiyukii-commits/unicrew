"use client";

import { useState, type ReactNode } from "react";
import { useTranslation } from "@/lib/i18n";
import {
  pageDisplay, pageSize, pageTheme, pageThemes, pageWidths, pageZoom, zoomLabel, zoomLevels,
  type DisplaySettings, type PageDisplay, type PageSize,
} from "@/lib/preview-display";

const sizes = Object.keys(pageWidths) as PageSize[];
const control = "min-w-0 max-w-full rounded-lg bg-[var(--color-surface)] px-2 py-1.5 text-xs text-[var(--color-text)]";
const row = "flex min-w-0 flex-wrap items-center gap-2 font-medium [overflow-wrap:anywhere]";

function WidthOptions() {
  const { t } = useTranslation();
  return <>{sizes.map((key) => <option key={key} value={key}>{t("previewWidth." + key)}</option>)}</>;
}

function ZoomOptions() {
  return <>{zoomLevels.map((n) => <option key={n} value={n}>{zoomLabel(n)}</option>)}</>;
}

function ThemeOptions() {
  const { t } = useTranslation();
  return <>{pageThemes.map((id) => <option key={id} value={id}>{t("previewTheme." + id)}</option>)}</>;
}

export function PreviewWidthSetting({ settings, onChange }: {
  settings: DisplaySettings;
  onChange: (patch: DisplaySettings) => void;
}) {
  const { t } = useTranslation();
  const { size, theme, zoom } = pageDisplay(settings);
  return <section className="space-y-2 text-xs text-[var(--color-text)]">
    <h4 className="text-sm font-semibold">{t("settingsNav.preview")}</h4>
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      <label className={row}>{t("settingsItem.previewWidth")}
        <select data-testid="setting-previewWidth" className={control}
          aria-describedby="preview-width-hint" value={size} onChange={(event) => {
            const value = pageSize(event.currentTarget.value);
            onChange({ previewWidth: value === "fit" ? undefined : value });
          }}><WidthOptions /></select>
      </label>
      <label className={row}>{t("settingsItem.previewZoom")}
        <select data-testid="setting-previewZoom" className={control} value={zoom} onChange={(event) => {
          const value = pageZoom(Number(event.currentTarget.value));
          onChange({ previewZoom: value === 1 ? undefined : value });
        }}><ZoomOptions /></select>
      </label>
      <label className={row}>{t("settingsItem.previewTheme")}
        <select data-testid="setting-previewTheme" className={control} value={theme}
          aria-describedby="preview-theme-hint" onChange={(event) => {
            const value = pageTheme(event.currentTarget.value);
            onChange({ previewTheme: value === "system" ? undefined : value });
          }}><ThemeOptions /></select>
      </label>
    </div>
    <p className="text-[var(--color-muted)]">
      <span id="preview-width-hint">{t("previewWidth.hint")}</span>{" "}
      <span id="preview-theme-hint">{t("previewTheme.hint")}</span>
    </p>
  </section>;
}

export function usePreviewSize() {
  return useState<Partial<PageDisplay>>({});
}

export function PreviewControls({ settings, selection }: {
  settings: DisplaySettings;
  selection: ReturnType<typeof usePreviewSize>;
}) {
  const { t } = useTranslation();
  const saved = pageDisplay(settings);
  const [temp, update] = selection;
  const defaults = (size: string) => <option value="default">{t("previewWidth.default", { size })}</option>;
  const current = pageDisplay(settings, temp);
  return <div className="flex max-h-[46%] flex-wrap items-center gap-x-3 gap-y-1 overflow-auto bg-[var(--color-bg)] px-3 py-1.5 text-xs text-[var(--color-text)]">
    <label className={row}>{t("previewWidth.change")}
      <select className={control} value={temp.size ?? "default"} onChange={(e) => {
        const value = e.currentTarget.value;
        update((prev) => ({ ...prev, size: value === "default" ? undefined : pageSize(value) }));
      }}>
        {defaults(t("previewWidth." + saved.size))}
        <WidthOptions />
      </select>
    </label>
    <label className={row}>{t("settingsItem.previewZoom")}
      <select className={control} data-preview-zoom value={temp.zoom ?? "default"} onChange={(e) => {
        const value = e.currentTarget.value;
        update((prev) => ({ ...prev, zoom: value === "default" ? undefined : pageZoom(Number(value)) }));
      }}>
        {defaults(zoomLabel(saved.zoom))}
        <ZoomOptions />
      </select>
    </label>
    <label className={row}>{t("settingsItem.previewTheme")}
      <select className={control} data-preview-theme value={temp.theme ?? "default"} onChange={(e) => {
        const value = e.currentTarget.value;
        update((prev) => ({ ...prev, theme: value === "default" ? undefined : pageTheme(value) }));
      }}>
        {defaults(t("previewTheme." + saved.theme))}
        <ThemeOptions />
      </select>
    </label>
    {current.size !== "fit" && <span className="text-[var(--color-muted)]">{t("previewWidth.scroll")}</span>}
  </div>;
}

// 表示中のページは作り直さず、枠の大きさと明暗の希望だけを変える。入力や位置を保つ。
export function PreviewFrame({ children, settings, selection }: {
  selection?: ReturnType<typeof usePreviewSize>;
  children: ReactNode;
  settings: DisplaySettings;
}) {
  const local = usePreviewSize();
  const chosen = selection ?? local;
  const { size, zoom, theme } = pageDisplay(settings, chosen[0]);
  // CSS の zoom は小さい倍率で内側の幅を丸める。表示用の外枠だけを伸縮し、
  // スマートフォンを選んだ時のページの判定を、どの倍率でも390pxに保つ。
  const width = pageWidths[size];
  const scaled = 100 / zoom + "%";
  return <div className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--color-surface)]">
    <PreviewControls settings={settings} selection={chosen} />
    <div className="min-h-0 min-w-0 flex-1 overflow-auto">
      <div className="mx-auto h-full overflow-clip" style={{ width: typeof width === "number" ? width * zoom : width }}>
        <div className="origin-top-left bg-white [&>iframe]:block" data-preview-size={size}
          style={{ width: typeof width === "number" ? width : scaled, height: scaled, transform: `scale(${zoom})`,
            colorScheme: theme === "system" ? "light dark" : theme }}>
          {children}
        </div>
      </div>
    </div>
  </div>;
}
