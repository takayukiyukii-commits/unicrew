"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useState, useSyncExternalStore } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { loadOffices } from "@/lib/office/store";
import { readProjectRaw, subscribePreferences, type ProjectTarget } from "@/lib/project-preferences";
import { parseWriterChanges, saveWriterChanges, writerFields, writerKey, writerPatch, type WriterChanges } from "@/lib/project-writer";
import { instructions } from "@/lib/short-text";
import type { AppSettings } from "@/lib/types";
import { GitWritingSettings } from "./GitWritingSettings";
import { WriterOptions } from "./ShortWriterSettings";

type Props = { target: ProjectTarget; settings: AppSettings };
const button = "rounded-md py-1 text-xs underline underline-offset-4";

export function ProjectWriterSettings({ target, settings }: Props) {
  const { t } = useTranslation();
  const key = writerKey(target.root);
  const raw = useSyncExternalStore(subscribePreferences, () => readProjectRaw(key), () => null);
  const changes = parseWriterChanges(raw);
  const effective = writerPatch(changes);
  const count = changes ? Object.keys(changes).length : 0;
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<{ status: string; raw: typeof raw }>();
  const [draft, setDraft] = useState<string>();
  const save = (next: WriterChanges, repair = false) => {
    const status = saveWriterChanges(target, loadOffices(), raw, next, repair);
    setNotice({ status, raw: status === "saved" ? readProjectRaw(key) : raw });
    if (status === "saved" && (repair || next.threadTitleInstructions !== changes?.threadTitleInstructions)) setDraft(undefined);
    return status;
  };
  const custom = changes?.threadTitleInstructions !== undefined;
  const sharedRule = typeof settings.threadTitleInstructions === "string" ? settings.threadTitleInstructions : "";
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary data-testid="setting-projectWriters" className="cursor-pointer py-1 font-medium"><SettingTile item="projectWriters" />
      {t("settingsItem.projectWriters")}
      {!!count && <span className="ms-2 text-xs">{t("projectPrefs.local")} ({count})</span>}
    </summary>
    {open && <div className="min-w-0 space-y-3 pt-2">
      <bdi className="block select-text text-xs">{target.root}</bdi>
      {notice && (notice.status !== "saved" || notice.raw === raw) &&
        <p role={notice.status === "saved" ? "status" : "alert"} className="text-xs">{t("projectPrefs." + notice.status)}</p>}
      {!changes ? <>
        <p role="alert">{t("projectPrefs.invalid")}</p>
        {typeof raw === "string" && <button type="button" className={button} data-repair-writers onClick={async () => {
          if (await askUser(t("worktree.repair", { folder: target.root }))) save({}, true);
        }}>{t("worktree.restore")}</button>}
      </> : <>
        {writerFields.map((kind) => <fieldset className="min-w-0 space-y-1" key={kind}
          aria-label={t("settingsItem." + kind)}>
          <WriterOptions kind={kind} settings={settings} change={(patch) => save({ ...changes, [kind]: patch[kind] })}
            project={{ label: t("settingsItem." + kind), value: changes[kind],
              shared: settings[kind] ?? (kind === "shortWriter" ? undefined :
                changes.shortWriter === undefined ? settings.shortWriter : effective.shortWriter) }} />
        </fieldset>)}
        <GitWritingSettings settings={settings} overrides={changes} change={(patch) => save({ ...changes, ...patch }) === "saved"} />
        <p className="text-xs">{t("writer.cost")} {t("writer.onlyAsked")}</p>
        <div className="space-y-1">
          <label className="flex flex-wrap items-center justify-between gap-2">
            {t("settingsItem.threadTitleInstructions")}
            <select className="max-w-full rounded-lg bg-[var(--color-panel)] px-2 py-2" data-project-rule
              value={custom ? "local" : "shared"} onChange={(e) => {
                const next = e.target.value === "shared" ? undefined : instructions(sharedRule) === null ? "" : sharedRule;
                save({ ...changes, threadTitleInstructions: next });
              }}>
              <option value="shared">{t("projectPrefs.shared")}</option>
              <option value="local">{t("writer.localRule")}</option>
            </select>
          </label>
          {custom && <>
            <textarea maxLength={800} rows={2} data-project-instructions className="w-full resize-y rounded-lg bg-[var(--color-panel)] px-2 py-2"
              aria-label={t("settingsItem.threadTitleInstructions")} aria-invalid={draft !== undefined}
              value={draft ?? changes.threadTitleInstructions} placeholder={t("writer.localEmpty")}
              onChange={(e) => {
                const value = e.target.value;
                if (instructions(value) === null || save({ ...changes, threadTitleInstructions: value }) !== "saved") setDraft(value);
                else setDraft(undefined);
              }} />
            {draft !== undefined && <p className="text-xs" role="alert">
              {t(instructions(draft) === null ? "writer.instructionsBad" : "writer.localFailed")}
            </p>}
          </>}
        </div>
        {count > 0 && <button type="button" className={button} data-reset-writers onClick={async () => {
          if (await askUser(t("projectPrefs.confirm", { n: count, folder: target.root }))) save({});
        }}>{t("projectPrefs.resetAll")}</button>}
      </>}
    </div>}
  </details>;
}
