"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { UsageOptionsPanel, UsageByModel } from "./UsageOptions";
import { usageView, defaultUsage } from "@/lib/office/usage-options";
import { useUsageOptions } from "@/lib/office/use-usage-options";
import { useClock } from "@/components/TimeFormat";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import { showUsd, usageSummary } from "@/lib/office/pricing";
import { readDeviceUsage } from "@/lib/office/store";
import { usePrices } from "@/lib/office/use-prices";
import { TokenAmounts } from "./office/TokenAmounts";
import { AgentIcon } from "./office/AgentIcon";
import { agentTitle } from "@/lib/office/agents";

export function DeviceUsage() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <details className="space-y-2 rounded-xl border border-[var(--color-border)] p-4 text-[13px]"
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary data-testid="setting-deviceUsage" className="cursor-pointer font-semibold"><SettingTile item="deviceUsage" />{t("settingsItem.deviceUsage")}</summary>
      {open && <UsageReport />}
    </details>
  );
}

/** 開いている間に数え直す間隔。会話の記録をまとめて読むので、短くしすぎない。 */
const EVERY_MS = 60_000;

// 開いている間だけ保存先を読み、自動で数え直す。閉じたら明細を手放す。
function UsageReport() {
  const { t } = useOfficeT();
  const clock = useClock();
  const [snapshot, setSnapshot] = useState(readDeviceUsage);
  useEffect(() => {
    const read = () => { if (!document.hidden) setSnapshot((shown) => readDeviceUsage() ?? shown); };
    const timer = setInterval(read, EVERY_MS);
    document.addEventListener("visibilitychange", read);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", read); };
  }, []);
  const [days, setDays] = useState(7);
  const [provider, setProvider] = useState("");
  const prices = usePrices();
  const {options,raw,invalid} = useUsageOptions();
  const shown = useMemo(() => snapshot && usageView(snapshot.rows,snapshot.at,options), [snapshot, options]);
  const summary = useMemo(() => snapshot && shown && usageSummary(shown, snapshot.at, days, prices ?? {}, provider),
    [snapshot, shown, days, prices, provider]);
  const total = summary?.total;
  return (
    <div className="space-y-2">
      {snapshot && <p className="text-xs text-[var(--color-secondary-text)]">{t("usage.deviceRead", { at: clock.date(snapshot.at) })}</p>}
      {!summary || !snapshot ? <p role="alert">{t("usage.unavailable")}</p> : <>
        {invalid ? <p role="alert">{t("usageView.error")}</p> :
          <UsageOptionsPanel previous={raw} options={options} rows={snapshot.rows} />}
        {!defaultUsage(options)&&<p role="status" data-usage-limited="">{t("usageView.adjusted")}</p>}
        {snapshot.incomplete && <p role="status" className="text-amber-800">{t("usage.partial")}</p>}
        <div className="flex flex-wrap gap-3">
          <label className="flex items-center gap-2">{t("usage.period")}
            <select className="rounded-md border bg-[var(--color-surface)] px-2 py-1" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[1, 7, 30, 90, 180, 365].map((n) => <option key={n} value={n}>
                {n === 1 ? t("usage.hours") : t("usage.days", { n })}
              </option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">{t("usage.provider")}<AgentIcon provider={summary.selected} />
            <select className="rounded-md border bg-[var(--color-surface)] px-2 py-1" value={summary.selected} onChange={(e) => setProvider(e.target.value)}>
              <option value="">{t("usage.all")}</option>
              {summary.providers.map((id) => <option key={id} value={id}>
                {id === "unknown" ? t("usage.legacy") : agentTitle(id)}
              </option>)}
            </select>
          </label>
        </div>
        <div data-usage-total="" aria-live="polite" className="space-y-1 tabular-nums">
          {total ? <>
            <TokenAmounts counts={total} />
            {total.reported !== null && <p>{t("usage.reported", { amount: showUsd(total.reported) })}</p>}
            {total.estimated !== null && <p>{t("usage.estimated", { amount: showUsd(total.estimated) })}</p>}
            {!!total.unknown && <p>{t("usage.unknown", { n: total.unknown })}</p>}
          </> : t("usage.none")}
        </div>
        {shown&&<UsageByModel rows={shown} at={snapshot.at} days={days} provider={summary.selected} prices={prices??{}} />}
      </>}
      <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{t("usage.deviceNote")}</p>
    </div>
  );
}
