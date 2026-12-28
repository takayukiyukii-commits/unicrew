"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { useTranslation } from "@/lib/i18n";
import { isCodexSpeed } from "@/lib/office/codex-speed";
import type { AppSettings } from "@/lib/types";
import { AgentIcon } from "./office/AgentIcon";
import { useModelCatalog } from "./office/useModelCatalog";
import { WslCatalogNote } from "./WslCatalogNote";

// 対応モデルは Codex 自身の一覧（codex debug models --bundled の service_tiers）から出す。推測で足さない。
export function CodexSpeedSettings({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const { t } = useTranslation();
  const { catalog, loading, place, refresh } = useModelCatalog("codex", null, true);
  const fast = (catalog?.models ?? []).filter((row) => row.fast).map((row) => row.id);
  const saved = settings.codexSpeed;
  const invalid = saved !== undefined && !isCodexSpeed(saved);
  const help = "text-xs leading-relaxed text-[var(--color-secondary-text)]";
  return <section className="space-y-2 text-[13px]">
    <SettingRow item="codexSpeed">
      <span><AgentIcon provider="codex" />{t("settingsItem.codexSpeed")}</span>
      <select data-testid="setting-codexSpeed" aria-describedby="codex-speed-help" aria-invalid={invalid}
        className="min-w-0 max-w-full rounded-md border bg-[var(--color-surface)] px-2 py-1.5"
        value={invalid ? "invalid" : saved ?? ""}
        onChange={(e) => {
          const value = e.target.value;
          if (value === "") onChange({ ...settings, codexSpeed: undefined });
          else if (isCodexSpeed(value)) onChange({ ...settings, codexSpeed: value });
        }}>
        <option value="">{t("codexSpeed.inherit")}</option>
        {invalid && <option value="invalid" disabled>{t("codexSpeed.reset")}</option>}
        <option value="standard">{t("codexSpeed.standard")}</option>
        <option value="fast">{t("codexSpeed.fast")}</option>
      </select>
    </SettingRow>
    <p id="codex-speed-help" className={help}>
      {invalid ? t("codexSpeed.reset") : saved === "fast" ? t("codexSpeed.fastHelp") : t("codexSpeed.help")}{" "}
      <span role="status">{place !== undefined && !catalog ? <WslCatalogNote failed={catalog === null} loading={loading} refresh={refresh} /> : loading ? t("codexSpeed.check") : catalog
        ? fast.length ? t("codexSpeed.models", { models: fast.join(", ") }) : t("codexSpeed.none")
        : <>{t("codexSpeed.unknown")} <button type="button" className="underline" onClick={refresh}>{t("compact.checkAgain")}</button></>}</span>
    </p>
  </section>;
}
