"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useState } from "react";
import { resourceReport, type Resources } from "@/lib/diagnostics";
import { useTranslation } from "@/lib/i18n";
import { isTauri, resourceSnapshot, tryWriteClipboard } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

export function Diagnostics({ version }: { version: string }) {
  const { t, locale } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<Resources | null>(null);
  const [error, setError] = useState(false);
  const report = data && resourceReport(data, version, locale);
  const measure = async () => {
    setLoading(true);
    setError(false);
    setData(null);
    try {
      setData(await resourceSnapshot());
    } catch (e) {
      console.warn("PC の状態を読み取れませんでした", e);
      setError(true);
    } finally {
      setLoading(false);
    }
  };
  const copy = async () => {
    if (!report) return;
    if (await tryWriteClipboard(report.snapshot)) showToast(t("diag.copied"));
    else showToast(t("diag.copyError"), "error");
  };
  return <details className="rounded-xl border border-[var(--color-border)] p-4 text-[13px]">
    <summary data-testid="setting-diagnostics" className="cursor-pointer font-semibold"><SettingTile item="diagnostics" />{t("settingsItem.diagnostics")}</summary>
    <p className="mt-2 text-xs text-[var(--color-muted)]">{t("diag.hint")}</p>
    {isTauri() && navigator.userAgent.includes("Windows")
      ? <button type="button" className="my-2 rounded-md border px-3 py-2" onClick={measure} disabled={loading} aria-busy={loading}>
          {t(loading ? "diag.measuring" : "diag.measure")}
        </button>
      : <p className="mt-2">{t("diag.windows")}</p>}
    {error && <p role="alert">{t("diag.error")}</p>}
    {report && <div aria-live="polite" className="space-y-2">
      <pre className="whitespace-pre-wrap rounded-lg bg-[var(--color-surface)] p-3">{report.snapshot}</pre>
      {report.missing && <p>{t("diag.missing")}</p>}
      {report.busy && <p>{t("diag.busy")}</p>}
      {report.pressure && <p>{t("diag.pressure")}</p>}
      {report.low && <p>{t("diag.low")}</p>}
      <button type="button" className="rounded-md border px-3 py-2" onClick={copy}>{t("diag.copy")}</button>
    </div>}
  </details>;
}
