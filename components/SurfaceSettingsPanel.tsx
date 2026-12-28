"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useTranslation } from "@/lib/i18n";
import { surfaceControls, surfaceValue, type SurfaceKey, type SurfaceSettings } from "@/lib/surfaces";

export function SurfaceSettingsPanel({ settings, change }: {
  settings: SurfaceSettings; change: (patch: SurfaceSettings) => void;
}) {
  const { t } = useTranslation();
  return <details className="min-w-0 space-y-3 text-[13px]">
    <summary className="text-sm font-semibold"><SettingTile item="appearanceContrast" />{t("surface.title")}</summary>
    <div className="surface-example" aria-hidden>
      <div><b>{t("surface.sample")}</b><span>{t("surface.sampleItem")}</span></div>
    </div>
    {(Object.keys(surfaceControls) as SurfaceKey[]).map((key) => {
      const { min, max, step, regular } = surfaceControls[key];
      const value = surfaceValue(key, settings[key]);
      const label = t("settingsItem." + key);
      const display = key === "panelAnimationDurationMs" ? t("surface.time", { n: value }) : value + "%";
      return <div key={key} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <label htmlFor={key} className="flex-[1_1_10rem]">{label}</label>
        <div className="flex min-w-0 flex-[2_1_13rem] items-center gap-2">
          <input data-testid={"setting-" + key} id={key} type="range" min={min} max={max} step={step}
            aria-valuetext={display} aria-describedby="surface-help" value={value} className="min-w-0 flex-1"
            onChange={(e) => change({ [key]: e.target.valueAsNumber === regular ? undefined : e.target.valueAsNumber })} />
          <output htmlFor={key} className="min-w-[5em] text-end tabular-nums">{display}</output>
        </div>
        {value !== regular && <button type="button" className="text-xs underline" aria-label={t("reading.restore", { label })}
          onClick={() => change({ [key]: undefined })}>{t("appearance.reset")}</button>}
      </div>;
    })}
    <p id="surface-help" className="text-xs leading-relaxed text-[var(--color-muted)]">{t("surface.help")}</p>
  </details>;
}
