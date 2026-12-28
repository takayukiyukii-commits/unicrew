"use client";

import { SettingRow, SettingTile } from "@/components/SettingsLayout";
import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { instructions } from "@/lib/short-text";
import { isWritingStyle, writingStyle, writingStyles, type GitWriting } from "@/lib/git-writing";

const field = "max-w-full min-w-0 rounded-lg bg-[var(--color-panel)] px-2 py-2 text-[var(--color-text)]";

export function GitWritingSettings({ settings, overrides, change }: {
  settings: GitWriting;
  overrides?: GitWriting;
  change: (patch: GitWriting) => boolean | void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string>();
  const picked = overrides ? overrides.gitWritingStyle ?? "" : writingStyle(settings);
  const custom = (picked || writingStyle(settings)) === "custom";
  const rule = (overrides ?? settings).gitWritingInstructions;
  const sharedRule = instructions(settings.gitWritingInstructions) ?? "";
  return <div className="space-y-2 text-[13px]">
    <SettingRow item="gitWritingStyle">
      {t("settingsItem.gitWritingStyle")}
      <select className={field} value={picked} data-git-style={overrides ? "project" : "common"}
        data-testid={overrides ? undefined : "setting-gitWritingStyle"} onChange={(e) => {
          const value = e.target.value;
          change({ gitWritingStyle: isWritingStyle(value) && (overrides || value !== "repo_conventions") ? value : undefined });
        }}>
        {overrides && <option value="">{t("projectPrefs.use", { value: t("gitStyle." + writingStyle(settings)) })}</option>}
        {writingStyles.map((kind) => <option key={kind} value={kind}>{t("gitStyle." + kind)}</option>)}
      </select>
    </SettingRow>
    <details className="space-y-2" key={String(custom)} open={custom}>
      <summary><SettingTile item="gitWritingInstructions" />{t("settingsItem.gitWritingInstructions")}</summary>
      <p className="text-xs">{t("gitStyle.when")}</p>
      {overrides && <label className="flex items-center gap-2">
        <input type="checkbox" role="switch" data-custom-git-rule checked={rule !== undefined}
          onChange={(e) => { setDraft(undefined); change({ gitWritingInstructions: e.target.checked ? sharedRule : undefined }); }} />
        {t("writer.localRule")}
      </label>}
      <textarea className={field + " block w-full resize-y"} data-git-rule={overrides ? "project" : "common"}
        aria-label={t("settingsItem.gitWritingInstructions")} aria-invalid={draft !== undefined}
        data-testid={overrides ? undefined : "setting-gitWritingInstructions"}
        value={draft ?? (typeof rule === "string" ? rule : sharedRule)} readOnly={!!overrides && rule === undefined}
        maxLength={800} rows={2} placeholder={t("gitStyle.example")}
        onChange={(e) => {
          const value = e.target.value;
          if (instructions(value) === null || change({ gitWritingInstructions: overrides || value ? value : undefined }) === false) {
            setDraft(value);
          } else setDraft(undefined);
        }} />
      {draft !== undefined && <p className="text-xs" role="alert">
        {t(instructions(draft) === null ? "writer.instructionsBad" : "writer.localFailed")}
      </p>}
    </details>
  </div>;
}
