"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { useTranslation } from "@/lib/i18n";
import { COMPACT_WINDOWS, isCompactWindow } from "@/lib/office/compact-window";
import type { AppSettings } from "@/lib/types";
import { AgentIcon } from "./office/AgentIcon";
import { useModelCatalog } from "./office/useModelCatalog";

export function CompactSettings({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const { t, locale } = useTranslation();
  const { catalog, loading, refresh } = useModelCatalog("claude", null, true);
  const ready = catalog?.autoCompactWindow === true;
  const saved = settings.autoCompactWindow;
  const invalid = saved !== undefined && !isCompactWindow(saved);
  const hint = settings.handoffHint;
  const select = "min-w-0 max-w-full rounded-md border bg-[var(--color-surface)] px-2 py-1.5";
  const help = "text-xs leading-relaxed text-[var(--color-secondary-text)]";

  return <section className="space-y-2 text-[13px]">
    <SettingRow item="autoCompactWindow">
      <span><AgentIcon provider="claude" />{t("settingsItem.autoCompactWindow")}</span>
      <select data-testid="setting-autoCompactWindow" className={select} aria-describedby="compact-window-help"
        value={invalid ? "invalid" : saved ?? ""} aria-invalid={invalid || (!loading && !ready && saved !== undefined)}
        onChange={(e) => {
          const value = e.target.value;
          if (value === "") onChange({ ...settings, autoCompactWindow: undefined });
          else if (ready && isCompactWindow(value)) onChange({ ...settings, autoCompactWindow: value });
        }}>
        <option value="">{t("compact.inherit")}</option>
        {invalid && <option value="invalid" disabled>{t("compact.reset")}</option>}
        {COMPACT_WINDOWS.map((value) => <option key={value} value={value} disabled={!ready}>
          {value === "auto" ? t("compact.auto") : t("compact.count", { n: Number(value).toLocaleString(locale) })}
        </option>)}
      </select>
    </SettingRow>
    <div id="compact-window-help" className={help}>
      <span role="status">{loading ? t("compact.check") : invalid || (!ready && saved !== undefined)
        ? t("compact.reset") : ready ? t("compact.help") : t("compact.noSupport")}</span>
      {!loading && !ready && <> <button type="button" className="underline" onClick={refresh}>{t("compact.checkAgain")}</button></>}
    </div>
    <SettingRow item="handoffHint">
      <span><AgentIcon provider="claude" />{t("settingsItem.handoffHint")}</span>
      <select data-testid="setting-handoffHint" className={select} aria-describedby="handoff-hint-help"
        value={hint === "off" || hint === "immediate" || hint === "beforeExpiry" ? hint : ""}
        onChange={(e) => {
          const value = e.target.value;
          onChange({ ...settings, handoffHint: value === "off" || value === "immediate" || value === "beforeExpiry" ? value : undefined });
        }}>
        <option value="">{t("usageSettings.onReturn")}</option>
        <option value="beforeExpiry">{t("usageSettings.beforeExpiry")}</option>
        <option value="immediate">{t("usageSettings.afterReply")}</option>
        <option value="off">{t("usageSettings.noHint")}</option>
      </select>
    </SettingRow>
    <p id="handoff-hint-help" className={help}>{t("usageSettings.handoffHelp")}
      {hint === "beforeExpiry" && <> {t("usageSettings.expiryHelp")}</>}</p>
    <SettingRow item="idleCompaction">
      <span><AgentIcon provider="claude" />{t("settingsItem.idleCompaction")}</span>
      <select data-testid="setting-idleCompaction" className={select} aria-describedby="idle-compact-help"
        value={settings.idleCompaction === "onReturn" || settings.idleCompaction === "beforeCacheExpires" ? settings.idleCompaction : ""}
        onChange={e => {
          const value = e.target.value;
          onChange({ ...settings, idleCompaction: value === "onReturn" || value === "beforeCacheExpires" ? value : undefined });
        }}>
        <option value="">{t("compact.idleOff")}</option>
        <option value="onReturn">{t("compact.whenBack")}</option>
        <option value="beforeCacheExpires">{t("compact.beforeExpiry")}</option>
      </select>
    </SettingRow>
    <p id="idle-compact-help" className={help}>{t("compact.idleHelp")}</p>
  </section>;
}
