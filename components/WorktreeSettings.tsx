"use client";

import { SettingTile, SettingRow } from "@/components/SettingsLayout";
import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { isTauri, pickWorkspace } from "@/lib/tauri";
import { showToast } from "@/lib/toast";
import type { AppSettings } from "@/lib/types";
import { BranchNamingSettings } from "./BranchNamingSettings";
import { WorktreeModules } from "./WorktreeModules";
import { moduleMode } from "@/lib/worktree-modules";
import { WorktreeCleanup } from "./WorktreeCleanup";
import { validBranchPart } from "@/lib/worktree";

export function WorktreeSettings({ settings, onChange }: {
  settings: AppSettings;
  onChange: (patch: Pick<AppSettings, "worktreeParent" | "worktreePrefix" | "worktreeCleanup" | "worktreeOrigin" | "fastWorktreeCheckout" | "worktreeSubmodules" | "branchNamingMode" | "branchNameInstructions">) => void;
}) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const choose = async () => {
    setChoosing(true);
    try {
      const path = await pickWorkspace({ defaultPath: settings.worktreeParent, title: t("worktree.choose") });
      if (path) onChange({ worktreeParent: path });
    } catch (error) {
      console.warn("作業場所の親フォルダを選べませんでした", error);
      showToast(t("worktree.failed"), "error");
    } finally {
      setChoosing(false);
    }
  };
  return <>
    <section className="space-y-3 rounded-xl border border-[var(--color-border)] p-4 text-[12.5px]">
      <p>{t("worktree.shared")}</p>
      <p>{t("worktree.about")}</p>
      <div className="space-y-1">
        <p className="font-medium">{t("settingsItem.worktreeParent")}</p>
        <p className="break-all">{settings.worktreeParent || t("worktree.default")}</p>
        <button type="button" data-testid="setting-worktreeParent" disabled={choosing || !isTauri()}
          className="rounded-md border px-3 py-1.5 disabled:opacity-50" onClick={choose}><SettingTile item="worktreeParent" />{t("worktree.choose")}</button>
        {settings.worktreeParent && <button type="button" disabled={choosing}
          className="ms-3 underline" onClick={() => onChange({ worktreeParent: undefined })}>{t("appearance.reset")}</button>}
        <p className="text-[var(--color-muted)]">{t("worktree.folderHint")}</p>
      </div>
      <SettingRow item="worktreePrefix">{t("settingsItem.worktreePrefix")}
        <input data-testid="setting-worktreePrefix" value={invalid ?? settings.worktreePrefix ?? ""}
          placeholder="unicrew" maxLength={32} autoCapitalize="none" spellCheck={false}
          aria-invalid={invalid !== null} aria-describedby="worktree-prefix-hint"
          className="mt-1 block w-full max-w-sm rounded-md border bg-transparent px-2 py-1.5 font-mono"
          onBlur={() => setInvalid(null)}
          onChange={(e) => {
            const value = e.target.value;
            if (value && !validBranchPart(value)) { setInvalid(value); return; }
            setInvalid(null);
            onChange({ worktreePrefix: value || undefined });
          }} />
      </SettingRow>
      <p id="worktree-prefix-hint" className="text-[var(--color-muted)]">{t("worktree.prefixHint")}</p>
      {invalid !== null && <p role="alert">{t("worktree.invalid")}</p>}
      <BranchNamingSettings settings={settings} onChange={onChange} />
      <SettingRow item="worktreeOrigin">
        <input type="checkbox" role="switch" data-testid="setting-worktreeOrigin" checked={settings.worktreeOrigin === true}
          aria-describedby="worktree-origin-hint" onChange={(e) => onChange({ worktreeOrigin: e.target.checked || undefined })} />
        {t("settingsItem.worktreeOrigin")}
      </SettingRow>
      <p id="worktree-origin-hint" className="text-[var(--color-muted)]">{t("worktree.originHint")}</p>
      <SettingRow item="fastWorktreeCheckout">
        <input type="checkbox" role="switch" data-testid="setting-fastWorktreeCheckout" checked={settings.fastWorktreeCheckout === true}
          aria-describedby="worktree-parallel-hint" onChange={(e) => onChange({ fastWorktreeCheckout: e.target.checked || undefined })} />
        {t("settingsItem.fastWorktreeCheckout")}
      </SettingRow>
      <p id="worktree-parallel-hint" className="text-[var(--color-muted)]">{t("worktree.parallelHint")}</p>
      <WorktreeModules scope="shared" mode={moduleMode(settings)}
        onChange={(v) => onChange({ worktreeSubmodules: v === "none" ? undefined : v })} />
    </section>
    <WorktreeCleanup settings={settings} onChange={onChange} />
  </>;
}
