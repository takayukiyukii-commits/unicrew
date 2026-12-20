"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { idleDays, reminderChoices, reminderTime, validTime } from "@/lib/office/organize";
import {
  arrangement, listChange, listPrefix, listTags, rowDetails, tagKey, visibleDetails, type ListSettings,
} from "@/lib/office/conversation-list";
import { loadOffices, PROJECTS_KEY } from "@/lib/office/store";

const row = "flex flex-wrap items-center justify-between gap-2";
const control = "max-w-full rounded-lg bg-[var(--color-panel,var(--color-bg))] px-2 py-1.5 text-[var(--color-text)]";
const note = "text-xs leading-relaxed text-[var(--color-secondary-text)]";

export function ConversationSettings({ settings, change }: {
  settings: ListSettings; change: (patch: ListSettings) => void;
}) {
  const { t } = useTranslation();
  const [known, setKnown] = useState<string[]>([]);
  useEffect(() => {
    const refresh = () => {
      const tags = new Map<string, string>();
      for (const office of loadOffices()) for (const tag of arrangement(office).value.tags ?? [])
        tags.set(tagKey(tag), tag);
      setKnown(Array.from(tags.values()));
    };
    const stored = (e: StorageEvent) => {
      if (!e.key || e.key === PROJECTS_KEY || e.key.startsWith(listPrefix)) refresh();
    };
    refresh();
    window.addEventListener("storage", stored);
    window.addEventListener(listChange, refresh);
    window.addEventListener("unicrew:roster", refresh);
    return () => {
      window.removeEventListener("storage", stored);
      window.removeEventListener(listChange, refresh);
      window.removeEventListener("unicrew:roster", refresh);
    };
  }, []);
  const hidden = listTags(settings.chatHiddenTags, 128) ?? [];
  const hiding = new Set(hidden.map(tagKey));
  const tags = [...hidden, ...known.filter((tag) => !hiding.has(tagKey(tag)))];
  const details = visibleDetails(settings.chatRowDetails);
  const days = settings.chatIdleDays;
  return <section className="space-y-3 rounded-xl bg-[var(--color-surface)] p-4 text-[13px] text-[var(--color-text)] [overflow-wrap:anywhere]">
    <h4 className="font-semibold">{t("settingsNav.organization")} <span className="ms-2 text-xs font-normal">{t("projectPrefs.shared")}</span></h4>
    <label className={row}>
      {t("settingsItem.chatGrouping")}
      <select data-testid="setting-chatGrouping" className={control} value={settings.chatGrouping === "flat" ? "flat" : "project"}
        onChange={(e) => change({ chatGrouping: e.target.value === "flat" ? "flat" : undefined })}>
        {["project", "flat"].map((value) => <option key={value} value={value}>{t("sort." + value)}</option>)}
      </select>
    </label>
    <label className={row}>
      {t("settingsItem.chatSort")}
      <select data-testid="setting-chatSort" className={control} value={settings.chatSort ?? "latest"}
        onChange={(e) => change({ chatSort: e.target.value === "created" ? "created" : e.target.value === "title" ? "title" : undefined })}>
        {["latest", "created", "title"].map((value) => <option key={value} value={value}>{t("sort." + value)}</option>)}
      </select>
    </label>
    <label className={row}>
      {t("settingsItem.chatIdleDays")}
      <select data-testid="setting-chatIdleDays" className={control} value={idleDays.some((value) => value === days) ? days : 7}
        onChange={(e) => change({ chatIdleDays: e.target.value === "7" ? undefined : Number(e.target.value) })}>
        {idleDays.map((value) => <option key={value} value={value}>{value ? t("sort.days", { n: value }) : t("sort.manual")}</option>)}
      </select>
    </label>
    <div className="space-y-1.5">
      <label className="flex items-center gap-2">
        <input type="checkbox" role="switch" data-testid="setting-chatSettleMerged" checked={settings.chatSettleMerged !== false}
          onChange={(e) => change({ chatSettleMerged: e.target.checked ? undefined : false })} />
        {t("settingsItem.chatSettleMerged")}
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" role="switch" data-testid="setting-chatKeepPulls" checked={settings.chatKeepPulls === true}
          onChange={(e) => change({ chatKeepPulls: e.target.checked || undefined })} />
        {t("settingsItem.chatKeepPulls")}
      </label>
      <p className={note}>{t("sort.prHint")}</p>
    </div>
    <fieldset className="space-y-1.5">
      <legend className="mb-1 font-medium">{t("settingsItem.chatReminders")}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {reminderChoices.map((key, i) => <label key={key} className="flex items-center gap-1.5">
          {t("sort." + key)}
          <input type="time" className={control} data-testid={i === 0 ? "setting-chatReminders" : undefined}
            value={reminderTime(key, settings.chatReminders)} onChange={(e) => {
              if (!validTime(e.target.value)) return;
              const next = { ...settings.chatReminders, [key]: e.target.value };
              if (reminderTime(key) === e.target.value) delete next[key];
              change({ chatReminders: Object.keys(next).length ? next : undefined });
            }} />
        </label>)}
      </div>
    </fieldset>
    <fieldset>
      <legend className="mb-1 font-medium">{t("settingsItem.chatRowDetails")}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {rowDetails.map((id, i) => <label key={id} className="flex items-center gap-2">
          <input type="checkbox" role="switch" data-testid={i === 0 ? "setting-chatRowDetails" : undefined}
            checked={details.includes(id)} onChange={(e) => {
              const next = e.target.checked ? [...details, id] : details.filter((v) => v !== id);
              change({ chatRowDetails: next.length === rowDetails.length ? undefined : next });
            }} />
          {t("sort." + id)}
        </label>)}
      </div>
    </fieldset>
    {(["chatHidePulls", "chatHideIssues", "chatHideUsage"] as const).map((id) => (
      <label className="flex items-center gap-2" key={id}>
        <input type="checkbox" role="switch" data-testid={`setting-${id}`} checked={settings[id] === true}
          onChange={(e) => change({ [id]: e.target.checked || undefined })} />
        {t(`settingsItem.${id}`)}
      </label>
    ))}
    <fieldset tabIndex={-1} data-testid="setting-chatHiddenTags" className="min-w-0 space-y-1.5">
      <legend className="mb-1 font-medium">{t("settingsItem.chatHiddenTags")}</legend>
      {tags.length ? <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1.5 overflow-auto">
        {tags.map((tag) => <label className="flex min-w-0 items-center gap-1.5" key={tag}>
          <input type="checkbox" role="switch" checked={hiding.has(tagKey(tag))} disabled={hidden.length >= 128 && !hiding.has(tagKey(tag))}
            onChange={(e) => {
              const next = e.target.checked ? [...hidden, tag] : hidden.filter((v) => tagKey(v) !== tagKey(tag));
              change({ chatHiddenTags: next.length ? next : undefined });
            }} /><bdi>{tag}</bdi>
        </label>)}
      </div> : <p className={note}>{t("sort.tagHint")}</p>}
      <p className={note}>{t("sort.attention")} {t("sort.archiveHint")}</p>
    </fieldset>
    <p className={note}>{t("sort.keys")}</p>
  </section>;
}
