"use client";

import { SettingGroup } from "@/components/SettingsLayout";
import { savedCodexPlace } from "@/lib/office/codex-place";
import { useOfficeT } from "@/lib/office/i18n";
import { useUsage } from "@/lib/office/usage-watch";
import { isTauri } from "@/lib/tauri";
import { UsageLimits } from "./office/UsageLimits";

/** 設定の「使用量と単価」の先頭に出す、契約の残り。on＝このページを開いている */
export function AccountUsage({ on, spent }: { on: boolean; spent?: boolean }) {
  const { t } = useOfficeT();
  const usage = useUsage([], savedCodexPlace() !== undefined, on);
  return <SettingGroup item="planLimits" heading={<h3>{t("quota.title")}</h3>} data-usage-check="" data-testid="setting-planLimits" tabIndex={-1}>
    {on && <>
      {!usage.targets.length && <p>{t(!isTauri() ? "usagePanel.desktop" : usage.ready ? "usagePanel.empty" : "quota.busy")}</p>}
      <UsageLimits usage={usage} spent={spent} heading="h4" />
    </>}
    <p className="text-xs text-[var(--color-secondary-text)]">{t("usagePanel.note")}</p>
  </SettingGroup>;
}
