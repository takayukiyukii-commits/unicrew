"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { loadOffices } from "@/lib/office/store";
import { readProjectRaw, subscribePreferences, type ProjectTarget } from "@/lib/project-preferences";
import {
  parseWorktreeChanges, periods, resolveWorktreeSettings, saveWorktreeChanges, worktreeKey, type WorktreeChanges,
} from "@/lib/project-worktree";
import { loadSettings } from "@/lib/storage";
import { isTauri, pickWorkspace } from "@/lib/tauri";
import type { AppSettings } from "@/lib/types";
import { moduleMode } from "@/lib/worktree-modules";
import { BranchNamingSettings } from "./BranchNamingSettings";
import { WorktreeModules } from "./WorktreeModules";
import { validBranchPart } from "@/lib/worktree";

const button = "text-xs underline underline-offset-4 disabled:opacity-50";
const input = "min-w-0 max-w-full rounded-lg bg-[var(--color-panel,var(--color-bg))] px-2 py-1.5 text-[var(--color-text)]";
const row = "flex flex-wrap items-center justify-between gap-x-4 gap-y-1";

export function ProjectWorktreeSettings({ target, settings }: { target: ProjectTarget; settings: AppSettings }) {
  const { t } = useTranslation();
  const key = worktreeKey(target.root);
  const raw = useSyncExternalStore(subscribePreferences, () => readProjectRaw(key), () => null);
  const changes = parseWorktreeChanges(raw);
  const current = resolveWorktreeSettings(settings, changes);
  const count = changes ? Object.keys(changes).length : 0;
  const [notice, setNotice] = useState<string>();
  const [invalid, setInvalid] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const changed = (event: StorageEvent) => {
      if (!event.key || event.key === key) { setNotice(undefined); setInvalid(undefined); }
    };
    window.addEventListener("storage", changed);
    return () => { mounted.current = false; window.removeEventListener("storage", changed); };
  }, [key]);

  const save = async (next: WorktreeChanges, repair = false) => {
    if (!mounted.current) return;
    const shared = loadSettings();
    if (resolveWorktreeSettings(shared, changes)?.autoUpdateDefault !== true &&
        resolveWorktreeSettings(shared, next)?.autoUpdateDefault &&
        !await askUser(t("worktree.autoConfirm", { folder: target.root }))) return;
    if (!mounted.current) return;
    const result = saveWorktreeChanges(target, loadOffices(), raw, next, repair);
    setNotice(result);
    setInvalid(undefined);
  };
  const choose = async () => {
    setChoosing(true);
    setNotice(undefined);
    try {
      const path = await pickWorkspace({ defaultPath: current?.worktreeParent, title: t("worktree.choose") });
      if (path) await save({ ...changes, parent: path });
    } catch (error) {
      console.warn("プロジェクトの保存先を選べませんでした", error);
      if (mounted.current) setNotice("chooseFailed");
    } finally { if (mounted.current) setChoosing(false); }
  };
  const option = (id: "merged" | "removed" | "idleDays" | "autoUpdateDefault" | "worktreeOrigin" | "fastWorktreeCheckout") => {
    const single = id === "autoUpdateDefault" || id === "worktreeOrigin" || id === "fastWorktreeCheckout";
    const name = t(single ? "settingsItem." + id :
      "cleanup." + (id === "idleDays" ? "idle" : id));
    const shared = single ? settings[id] === true :
      id === "idleDays" ? settings.worktreeCleanup?.idleDays ?? 0 : settings.worktreeCleanup?.[id] === true;
    const values = id === "idleDays" ? [0, ...periods] : [false, true];
    const label = (v: boolean | number) => typeof v === "boolean" ? t(v ? "projectPrefs.on" : "projectPrefs.off") :
      v ? t("cleanup.days", { days: v }) : t("cleanup.off");
    return <label className={row}>
      <span className="min-w-0 flex-[1_1_13rem]">{name}</span>
      <select className={input} id={"project-worktree-" + id} value={String(changes?.[id] ?? "")}
        onChange={(e) => save({ ...changes, [id]: values.find((v) => String(v) === e.target.value) })}>
        <option value="">{t("projectPrefs.use", { value: label(shared) })}</option>
        {values.map((v) => <option key={String(v)} value={String(v)}>{label(v)}</option>)}
      </select>
    </label>;
  };

  return <details>
    <summary tabIndex={0} data-testid="setting-projectWorktrees" className="cursor-pointer py-1 font-medium"><SettingTile item="projectWorktrees" />
      {t("settingsItem.projectWorktrees")}
      {!!count && <span className="ms-2 text-xs">{t("projectPrefs.local")} ({count})</span>}
    </summary>
    <div className="space-y-3 pt-2">
      <bdi className="block select-text text-xs">{target.root}</bdi>
      {notice && <p role={notice === "saved" ? "status" : "alert"} className="text-xs">
        {t(notice === "chooseFailed" ? "worktree.failed" : "projectPrefs." + notice)}
      </p>}
      {!changes || !current ? <>
        <p role="alert">{t("projectPrefs.invalid")}</p>
        {typeof raw === "string" && <button type="button" className={button} onClick={async () => {
          if (await askUser(t("worktree.repair", { folder: target.root }))) save({}, true);
        }}>{t("worktree.restore")}</button>}
      </> : <fieldset disabled={choosing} className="min-w-0 space-y-3">
        <p className="text-xs">{t("worktree.choices")}</p>
        <div className="space-y-1">
          <p className="font-medium">{t("settingsItem.worktreeParent")}</p>
          <p className="select-text break-all" data-project-parent="">
            {changes.parent === undefined ? t("projectPrefs.use", { value: settings.worktreeParent || t("worktree.default") }) :
              current.worktreeParent || t("worktree.default")}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button id="project-worktree-parent" type="button" className={button} onClick={choose}
              disabled={!isTauri()}>{t("worktree.choose")}</button>
            {changes.parent !== null && <button type="button" className={button}
              onClick={() => save({ ...changes, parent: null })}>{t("worktree.useApp")}</button>}
            {changes.parent !== undefined && <button type="button" className={button}
              onClick={() => save({ ...changes, parent: undefined })}>{t("projectPrefs.reset")}</button>}
          </div>
          <p className="text-xs">{t("worktree.folderHint")}</p>
        </div>
        <label className={row}>{t("settingsItem.worktreePrefix")}
          <input id="project-worktree-prefix" className={input + " font-mono"} maxLength={32}
            placeholder={settings.worktreePrefix ?? "unicrew"} value={invalid ?? changes.prefix ?? ""}
            autoCapitalize="none" spellCheck={false} aria-invalid={invalid !== undefined}
            aria-describedby="project-worktree-hint" onBlur={() => setInvalid(undefined)}
            onChange={(e) => {
              const v = e.target.value;
              if (v && !validBranchPart(v)) { setInvalid(v); setNotice(undefined); return; }
              save({ ...changes, prefix: v || undefined });
            }} />
        </label>
        <p id="project-worktree-hint" className="text-xs">{t("worktree.inheritPrefix")}</p>
        {invalid !== undefined && <p role="alert">{t("worktree.invalid")}</p>}
        <BranchNamingSettings settings={settings} overrides={changes} onChange={(patch) => save({ ...changes, ...patch })} />
        {option("worktreeOrigin")}
        <p className="text-xs">{t("worktree.originHint")}</p>
        {option("fastWorktreeCheckout")}
        <p className="text-xs">{t("worktree.parallelHint")}</p>
        <WorktreeModules scope="project" mode={changes.worktreeSubmodules} shared={moduleMode(settings)}
          onChange={(worktreeSubmodules) => save({ ...changes, worktreeSubmodules })} />
        <p className="font-medium">{t("settingsItem.worktreeCleanup")}</p>
        <p className="text-xs">{t("worktree.candidates")}</p>
        {option("removed")}{option("merged")}{option("idleDays")}
        {option("autoUpdateDefault")}
        <p className="text-xs">{t("settingsHint.autoUpdateDefault")}</p>
        {!!count && <button type="button" className={button} data-reset-worktree="" onClick={async () => {
          if (await askUser(t("worktree.resetProject", { n: count, folder: target.root }))) save({});
        }}>{t("projectPrefs.resetAll")}</button>}
      </fieldset>}
    </div>
  </details>;
}
