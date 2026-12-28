"use client";

import { SettingGroup, SettingTile } from "@/components/SettingsLayout";
import { useEffect, useState, useSyncExternalStore } from "react";
import { askUser } from "@/lib/ask-user";
import { validTitle } from "@/lib/office/thread-title";
import { labelRaw, parseProjectLabel, saveProjectLabel } from "@/lib/project-label";
import { ProjectRepositories } from "./ProjectRepositories";
import { ProjectWriterSettings } from "./ProjectWriterSettings";
import { ProjectWorktreeSettings } from "./ProjectWorktreeSettings";
import { ProjectStartSummary } from "./NewChatSettings";
import { useTranslation } from "@/lib/i18n";
import { loadOffices, PROJECTS_KEY } from "@/lib/office/store";
import {
  commonChoice, parseProjectChanges, preferenceKey, projectChoices, projectKeys,
  readProjectRaw, sameProjectTarget, saveProjectChanges, subscribePreferences,
  type ProjectChanges, type ProjectChoice, type ProjectTarget,
} from "@/lib/project-preferences";
import type { AppSettings } from "@/lib/types";

const groups = [
  { id: "projectOrganize", keys: ["chatIdleDays", "chatSettleMerged", "chatKeepPulls", "keepWorkspaceVisible", "responseStreamingMode"] },
  { id: "projectReview", keys: ["reviewLayout", "reviewColors", "reviewIgnore", "reviewExpand", "reviewAuto", "prWriting", "reviewGuide"] },
] as const;
const layout = "flex flex-wrap items-center justify-between gap-x-4 gap-y-1";
const button = "text-xs underline underline-offset-4";
const input = "min-w-0 max-w-full rounded-lg bg-[var(--color-panel,var(--color-bg))] px-2 py-1.5 text-[var(--color-text)]";

export function ProjectSettings({ settings, target, onStart }: { settings: AppSettings; target?: ProjectTarget; onStart: (part: "agent" | "permission") => void }) {
  const { t } = useTranslation();
  // 表示中に別の窓で会話を移しても、別のフォルダの編集にすり替えない。
  const [initial] = useState(target);
  const [available, setAvailable] = useState(() => !!initial && sameProjectTarget(initial, loadOffices()));
  const [notice, setNotice] = useState<string>();
  const id = preferenceKey(initial?.root);
  const raw = useSyncExternalStore(subscribePreferences, () => readProjectRaw(id), () => null);
  const changes = parseProjectChanges(raw);
  const missing = !available || !target || !initial || target.id !== initial.id || target.createdAt !== initial.createdAt ||
    target.root !== initial.root || target.workspace !== initial.workspace || target.folderVisit !== initial.folderVisit;
  const modified = projectKeys.filter((key) => changes?.[key] !== undefined);
  useEffect(() => {
    if (!initial) return;
    const check = () => setAvailable(sameProjectTarget(initial, loadOffices()));
    const storage = (e: StorageEvent) => {
      if (e.key === null || e.key === PROJECTS_KEY || e.key === "unicrew.offices.v1") check();
      if (e.key === id || !e.key) setNotice(undefined);
    };
    check();
    window.addEventListener("storage", storage);
    window.addEventListener("unicrew:roster", check);
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener("unicrew:roster", check);
    };
  }, [initial, id]);

  const save = (next: ProjectChanges) => {
    if (missing || !initial || !changes) return;
    const status = saveProjectChanges(initial, loadOffices(), raw, next);
    if (status === "missing") setAvailable(false);
    setNotice(status);
  };
  const display = (key: ProjectChoice, value: ProjectChanges[ProjectChoice]) => {
    if (key === "reviewLayout" || key === "reviewColors") return t("reviewSettings." + value);
    if (key === "responseStreamingMode") return t("stream." + value);
    if (key === "chatIdleDays") return value ? t("sort.days", { n: Number(value) }) : t("sort.manual");
    return t((key === "reviewExpand" ? !value : value) ? "projectPrefs.on" : "projectPrefs.off");
  };
  const heading = (key: ProjectChoice) => t("settingsItem." + (key === "reviewExpand" ? "reviewFold" : key));
  const change = (key: ProjectChoice, v: string) => {
    const next = { ...changes };
    if (!v) delete next[key];
    else {
      const value = projectChoices[key].find((x) => String(x) === v);
      if (value === undefined) return;
      Object.assign(next, { [key]: value });
    }
    save(next);
  };
  return <SettingGroup tabIndex={-1} data-testid="setting-projectOptions" item="projectOptions"
    heading={<h4>{t("settingsItem.projectOptions")}</h4>} className="space-y-3 text-[13px] [overflow-wrap:anywhere]">
    {initial && <bdi className="block select-text text-xs">{initial.root}</bdi>}
    {!initial && !target ? <p>{t("projectPrefs.empty")}</p> : missing || !changes || !initial ?
      <p role="alert">{t(missing ? "projectPrefs.missing" : "projectPrefs.invalid")}</p> : <>
        <ProjectLabelSetting target={initial} />
        <ProjectStartSummary root={initial.root} open={onStart} />
        <ProjectWriterSettings target={initial} settings={settings} />
        <ProjectRepositories target={initial} />
        <ProjectWorktreeSettings target={initial} settings={settings} />
        <div className={layout}>
          <span>{t("projectPrefs.count", { n: modified.length })}</span>
          {modified.length > 0 && <button type="button" className={button} data-reset-project=""
            onClick={async () => {
              if (await askUser(t("projectPrefs.confirm", { folder: initial.root, n: modified.length }))) save({});
            }}>{t("projectPrefs.resetAll")}</button>}
        </div>
        {notice && <p role={notice === "saved" ? "status" : "alert"} className="text-xs">{t("projectPrefs." + notice)}</p>}
        {groups.map(({ id: group, keys }) => <details key={group}>
          <summary tabIndex={0} data-testid={"setting-" + group} className="cursor-pointer py-1 font-medium"><SettingTile item={group} />
            {t("settingsItem." + group)}
            {keys.some((key) => modified.includes(key)) && <span className="ms-2 text-xs">
              {t("projectPrefs.local")} ({keys.filter((key) => modified.includes(key)).length})</span>}
          </summary>
          <div className="space-y-3 pt-2">
            {group === "projectReview" && <p className="text-xs">{t("projectPrefs.next")}</p>}
            {keys.map((key) => <div className={layout} key={key}>
              <label htmlFor={"project-" + key} className="min-w-0 flex-[1_1_13rem]">{heading(key)}</label>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                {changes[key] !== undefined && <button type="button" className={button} aria-label={heading(key) + " · " + t("projectPrefs.reset")}
                  onClick={() => change(key, "")}>{t("projectPrefs.reset")}</button>}
                <select id={"project-" + key} className={input} value={String(changes[key] ?? "")}
                  onChange={(e) => change(key, e.target.value)}>
                  <option value="">{t("projectPrefs.use", { value: display(key, commonChoice(settings, key)) })}</option>
                  {projectChoices[key].map((item) => <option value={String(item)} key={String(item)}>{display(key, item)}</option>)}
                </select>
              </div>
            </div>)}
          </div>
        </details>)}
      </>}
  </SettingGroup>;
}

function ProjectLabelSetting({ target }: { target: ProjectTarget }) {
  const { t } = useTranslation();
  const raw = useSyncExternalStore(subscribePreferences, () => labelRaw(target.root), () => null);
  const current = parseProjectLabel(raw);
  const [draft, setDraft] = useState<{ value: string; before: typeof raw }>();
  const [status, setStatus] = useState<string>();
  const value = draft?.value ?? current?.label ?? "";
  const name = validTitle(value);
  const conflict = draft && draft.before !== raw;
  const note = !current ? "invalid" : conflict ? "conflict" : draft && !name ? "badLabel" : status;
  const save = (label?: string) => {
    if (!current || conflict) return;
    const result = saveProjectLabel(target, loadOffices(), raw, label);
    if (result === "saved") setDraft(undefined);
    setStatus(result);
  };
  return <div data-project-label="">
    <div className={layout}>
      <label htmlFor="project-name">{t("projectPrefs.label")}</label>
      <div className="flex max-w-full flex-wrap items-center gap-2">
        <input id="project-name" className={input} aria-invalid={note === "badLabel"}
          aria-describedby={note ? "project-name-note" : undefined} maxLength={40} value={value} disabled={!current || !!conflict}
          onChange={(e) => { setDraft({ before: raw, value: e.target.value }); setStatus(undefined); }} />
        {draft ? <>
          <button type="button" className={button + " disabled:opacity-50"} disabled={!name || !!conflict || name === current?.label}
            onClick={() => { if (name) save(name); }}>{t("common.save")}</button>
          <button type="button" className={button} onClick={() => { setDraft(undefined); setStatus(undefined); }}>{t("common.cancel")}</button>
        </> : current?.label && <button type="button" className={button} onClick={() => save()}>{t("projectPrefs.folderName")}</button>}
      </div>
    </div>
    {note && <p id="project-name-note" className="text-xs" role={note === "saved" ? "status" : "alert"}>
      {t("projectPrefs." + note)}
    </p>}
  </div>;
}
