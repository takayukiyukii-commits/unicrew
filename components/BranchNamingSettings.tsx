"use client";

import { SettingRow, SettingTile } from "@/components/SettingsLayout";
import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { branchMode, isNamingMode, namingModes, type BranchNaming } from "@/lib/worktree-naming";
import { instructions } from "@/lib/short-text";

const field = "min-w-0 max-w-full rounded-lg bg-[var(--color-panel)] px-2 py-2 text-[var(--color-text)]";

export function BranchNamingSettings({ settings, overrides, onChange }: {
  settings: BranchNaming;
  overrides?: BranchNaming;
  onChange: (patch: BranchNaming) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string>();
  const mode = overrides ? overrides.branchNamingMode ?? "" : branchMode(settings);
  const rule = (overrides ?? settings).branchNameInstructions;
  const active = (mode || branchMode(settings)) === "custom";
  return <div className="min-w-0 space-y-2">
    <SettingRow item="branchNamingMode">
      {t("settingsItem.branchNamingMode")}
      <select className={field} data-naming={overrides ? "project" : "common"}
        data-testid={overrides ? undefined : "setting-branchNamingMode"} value={mode}
        onChange={(e) => {
          const value = e.target.value;
          onChange({ branchNamingMode: isNamingMode(value) && (overrides || value !== "static") ? value : undefined });
        }}>
        {overrides && <option value="">{t("projectPrefs.use", { value: t("branch." + branchMode(settings)) })}</option>}
        {namingModes.map((m) => <option key={m} value={m}>{t("branch." + m)}</option>)}
      </select>
    </SettingRow>
    {(mode || branchMode(settings)) !== "static" && <p className="text-xs">{t("branch.choose")}</p>}
    <details key={String(active)} open={active} className="space-y-2">
      <summary className="cursor-pointer"><SettingTile item="branchNameInstructions" />{t("settingsItem.branchNameInstructions")}</summary>
      <p className="text-xs">{t("branch.rule")}</p>
      {overrides && <label className="flex items-center gap-2">
        <input type="checkbox" role="switch" data-naming-custom checked={rule !== undefined} onChange={(e) => {
          setDraft(undefined);
          onChange({ branchNameInstructions: e.target.checked ? instructions(settings.branchNameInstructions) ?? "" : undefined });
        }} />{t("writer.localRule")}
      </label>}
      <textarea className={field + " block w-full resize-y"} maxLength={800} rows={2}
        data-naming-instructions={overrides ? "project" : "common"}
        data-testid={overrides ? undefined : "setting-branchNameInstructions"}
        aria-label={t("settingsItem.branchNameInstructions")} aria-invalid={draft !== undefined}
        placeholder={t("branch.example")} readOnly={!!overrides && rule === undefined}
        value={draft ?? (typeof rule === "string" ? rule : instructions(settings.branchNameInstructions) ?? "")}
        onChange={(e) => {
          const value = e.target.value;
          if (instructions(value) === null) { setDraft(value); return; }
          setDraft(undefined);
          onChange({ branchNameInstructions: overrides || value ? value : undefined });
        }} />
      {draft !== undefined && <p role="alert">{t("writer.instructionsBad")}</p>}
    </details>
  </div>;
}
