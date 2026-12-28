"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { checkModules } from "@/lib/tauri";
import { isModuleMode, moduleModes, type ModuleMode, type ModuleSetup } from "@/lib/worktree-modules";

export function WorktreeModules({ scope, mode, shared, onChange }: {
  scope: "shared" | "project" | "once";
  mode?: ModuleMode;
  shared?: ModuleMode;
  onChange: (mode?: ModuleMode) => void;
}) {
  const { t } = useTranslation();
  const project = scope === "project";
  const description = "modules-help-" + scope;
  return <div className="min-w-0 space-y-1">
    <SettingRow item="worktreeSubmodules">
      <span className="font-medium">{t("settingsItem.worktreeSubmodules")}</span>
      <select value={mode ?? (project ? "" : "none")} aria-describedby={description}
        data-testid={scope === "shared" ? "setting-worktreeSubmodules" : undefined} data-module-mode={scope}
        className="min-w-0 max-w-full rounded-md bg-[var(--color-panel,var(--color-bg))] px-2 py-1.5 text-[var(--color-text)]"
        onChange={(e) => {
          const v = e.target.value;
          if (project && v === "") onChange(undefined);
          else if (isModuleMode(v)) onChange(v);
        }}>
        {project && <option value="">{t("projectPrefs.use", { value: t("modules." + (shared ?? "none")) })}</option>}
        {moduleModes.map((v) => <option value={v} key={v}>{t("modules." + v)}</option>)}
      </select>
    </SettingRow>
    <p id={description} className="text-xs">{t(scope === "once" && mode === "none" ? "modules.offHint" : "modules.about")}</p>
  </div>;
}

export function WorktreeModulesStatus({ root, branch, workspace, setup }: {
  root: string; branch: string; workspace: string; setup: ModuleSetup;
}) {
  const { t } = useTranslation();
  const [result, setResult] = useState<"ok" | "checking" | "missing" | "failed" | null>(null);
  const check = async () => {
    setResult("checking");
    try { setResult(await checkModules(workspace, root, branch, setup.mode) ? "ok" : "missing"); }
    catch (e) {
      console.warn("サブモジュールの準備を確認できませんでした", e);
      setResult("failed");
    }
  };
  return <div className="space-y-1">
    <p>{t("settingsItem.worktreeSubmodules")} · {t("modules." + setup.mode)}</p>
    <p role="status">{t("modules." + (result ?? (setup.complete ? "ready" : "partial")))}</p>
    <button type="button" className="underline underline-offset-4" disabled={result === "checking"} onClick={check}>
      {t("modules.check")}
    </button>
  </div>;
}
