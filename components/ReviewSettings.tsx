"use client";

import { useTranslation } from "@/lib/i18n";
import { reviewOptions, type ReviewOptions } from "@/lib/office/line-review";
import type { AppSettings } from "@/lib/types";

// 背景と文字の色に加えて、画面でも記号で変更を区別する。
export function reviewStyle(colors: ReviewOptions["colors"], before: boolean) {
  switch (colors) {
    case "blueOrange": return before ? "bg-orange-100 text-orange-950" : "bg-blue-100 text-blue-950";
    case "purpleGreen": return before ? "bg-purple-100 text-purple-950" : "bg-green-100 text-green-950";
    case "mono": return before ? "bg-zinc-800 text-white" : "bg-zinc-100 text-zinc-950";
    default: return before ? "bg-red-100 text-red-950" : "bg-emerald-100 text-emerald-950";
  }
}

export function ReviewSettings({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const { t } = useTranslation();
  const options = reviewOptions(settings);
  const select = "rounded-md border bg-[var(--color-surface)] px-2 py-1.5";
  return (
    <section className="space-y-3 rounded-xl border border-[var(--color-border)] p-4 text-[13px]">
      <h4 className="font-semibold">{t("settingsItem.projectReview")} <span className="ms-2 text-xs font-normal">{t("projectPrefs.shared")}</span></h4>
      <p>{t("reviewSettings.hint")}</p>
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-wrap items-center gap-2">{t("settingsItem.reviewLayout")}
          <select data-testid="setting-reviewLayout" className={select} value={options.layout ?? ""}
            onChange={(e) => onChange({ ...settings, reviewLayout: e.target.value === "split" ? "split" : undefined })}>
            <option value="">{t("reviewSettings.unified")}</option>
            <option value="split">{t("reviewSettings.split")}</option>
          </select>
        </label>
        <label className="flex flex-wrap items-center gap-2">{t("settingsItem.reviewColors")}
          <select data-testid="setting-reviewColors" className={select} value={options.colors ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              onChange({ ...settings, reviewColors: v === "blueOrange" || v === "purpleGreen" || v === "mono" ? v : undefined });
            }}>
            <option value="">{t("reviewSettings.normal")}</option>
            <option value="blueOrange">{t("reviewSettings.blueOrange")}</option>
            <option value="purpleGreen">{t("reviewSettings.purpleGreen")}</option>
            <option value="mono">{t("reviewSettings.mono")}</option>
          </select>
        </label>
      </div>
      <div className={options.layout === "split" ? "grid grid-cols-2" : "grid"} aria-hidden="true">
        <code className={reviewStyle(options.colors, true) + " p-2"}>− 1&nbsp; size = 12</code>
        <code className={reviewStyle(options.colors, false) + " p-2"}>+ 1&nbsp; size = 16</code>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" role="switch" data-testid="setting-reviewIgnore" checked={!!options.ignoreSpaces}
          onChange={(e) => onChange({ ...settings, reviewIgnore: e.target.checked || undefined })} />
        {t("settingsItem.reviewIgnore")}
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" role="switch" data-testid="setting-reviewFold" checked={!options.expand}
          onChange={(e) => onChange({ ...settings, reviewExpand: !e.target.checked || undefined })} />
        {t("settingsItem.reviewFold")}
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" role="switch" data-testid="setting-reviewAuto" checked={!!options.autoOpen} aria-describedby="review-auto-help"
          onChange={(e) => onChange({ ...settings, reviewAuto: e.target.checked || undefined })} />
        {t("settingsItem.reviewAuto")}
      </label>
      <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]" id="review-auto-help">{t("reviewSettings.autoHint")}</p>
    </section>
  );
}
