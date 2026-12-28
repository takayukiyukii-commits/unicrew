"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useState } from "react";
import { instructions, isWriter, writerCatalog, writerLabel, type ShortWriter, type WriterField } from "@/lib/short-text";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import { agentTitle } from "@/lib/office/agents";
import { effortLabels, modelTitle } from "@/lib/office/model-options";
import type { AppSettings } from "@/lib/types";
import { AgentIcon } from "./office/AgentIcon";
import { useModelCatalog } from "./office/useModelCatalog";

const field = "max-w-full min-w-0 rounded-lg bg-[var(--color-panel)] px-2 py-2 text-[var(--color-text)]";
const row = "flex flex-wrap items-center justify-between gap-2";
type Props = { kind: WriterField; settings: AppSettings; change: (patch: Partial<AppSettings>) => void };

export function WriterOptions({ kind, settings, change, project }: Props & {
  project?: { value?: ShortWriter | false; shared?: ShortWriter | false; label: string };
}) {
  const { t } = useTranslation();
  const { t: chat } = useOfficeT();
  const current = project ? project.value : settings[kind];
  const shared = project ? project.shared : settings.shortWriter;
  const inherit = !!project || kind !== "shortWriter";
  const allowed = settings.authMode === "subscription";
  const active = isWriter(current) ? current : null;
  const claude = useModelCatalog(allowed ? "claude" : undefined, active?.provider === "claude" ? active : null, true);
  const codex = useModelCatalog(allowed ? "codex" : undefined, active?.provider === "codex" ? active : null, true, true);
  const groups = (["claude", "codex"] as const).map((provider) => {
    const list = provider === "claude" ? claude : codex;
    const available = writerCatalog(provider, list.catalog);
    return { provider, models: list.rows.filter((m) => available.some((candidate) => candidate.id === m.id)) };
  });
  const value = active ? active.model : current === undefined && inherit ? "shared" : !current ? "none" : "invalid";
  const currentRow = groups.find((g) => g.provider === active?.provider)?.models.find((row) => row.id === value);
  const pending = claude.loading || codex.loading;
  const invalid = current && (!currentRow || (active?.effort && !currentRow.efforts.includes(active.effort)));
  const save = (writer?: ShortWriter | false) => change({ [kind]: writer });
  return <>
    <label className={row}>{project?.label ?? t("writer.agent")}
      <select className={field} value={value} data-writer={kind} data-writer-project={project ? "" : undefined} onChange={(e) => {
        const id = e.target.value;
        if (inherit && id === "shared") return save();
        if (id === "none") return save(inherit ? false : undefined);
        for (const { provider, models } of groups) {
          const selected = models.find((m) => m.id === id);
          if (selected) return save({ provider, model: selected.id });
        }
      }}>
        {inherit && <option value="shared">{t("writer.shared", { model: isWriter(shared) ? writerLabel(shared) : t("writer.none") })}</option>}
        <option value="none">{t("writer.none")}</option>
        {current && !currentRow && <option disabled value={value}>{active ? writerLabel(active) : chat("model.invalid")}</option>}
        {groups.map(({ provider, models }) => models.length > 0 && <optgroup key={provider} label={agentTitle(provider)}>
          {models.map(({ id }) => <option key={id} value={id}>{modelTitle(id)}</option>)}
        </optgroup>)}
      </select>
    </label>
    {currentRow && active && currentRow.efforts.length > 0 && <label className={row}>{t("writer.effort")}
      <select className={field} data-writer-effort={kind} value={active.effort ?? ""} onChange={(e) => {
        const effort = currentRow.efforts.find((key) => key === e.target.value);
        save({ provider: active.provider, model: active.model, ...(effort ? { effort } : {}) });
      }}>
        <option value="">{t("writer.default")}</option>
        {invalid && active.effort && <option value={active.effort} disabled>{effortLabels[active.effort]}</option>}
        {currentRow.efforts.map((key) => <option key={key} value={key}>{effortLabels[key]}</option>)}
      </select>
    </label>}
    {!allowed ? <p role="status">{t("writer.subscription")}</p> :
      pending ? <p role="status">{t("writer.wait")}</p> :
      invalid ? <p role="alert">{t("writer.verify")}</p> :
      groups.every((g) => !g.models.length) && <p role="status">{t("writer.noModels")}</p>}
    {!project && <p className="text-xs">{t("writer.cost")}</p>}
    {allowed && (!project || kind === "shortWriter") && <details className="text-xs text-[var(--color-secondary-text)]">
      <summary><SettingTile item="shortWriter" />{t("writer.options")}</summary>
      <p className="pt-1">{t("writer.versions")} {t("writer.onlyAsked")}</p>
      <button type="button" className="py-1 underline" disabled={pending}
        onClick={() => { claude.refresh(); codex.refresh(); }}>{t("writer.retry")}</button>
    </details>}
  </>;
}

export function ShortWriterSettings(props: Props) {
  const { t } = useTranslation();
  const { kind, settings, change } = props;
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const inherit = kind !== "shortWriter" && settings[kind] === undefined;
  const effective = inherit ? settings.shortWriter : settings[kind];
  const label = isWriter(effective) ? writerLabel(effective) : t("writer.none");
  return <details className="min-w-0 space-y-2 text-[13px] text-[var(--color-text)] [overflow-wrap:anywhere]"
    onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary data-testid={"setting-" + kind} className="font-medium"><SettingTile item={kind} />
      <span>{t("settingsItem." + kind)}</span>
      <span className="set-value">
        {isWriter(effective) && <AgentIcon provider={effective.provider} size={14} />}
        {inherit ? t("writer.shared", { model: label }) : label}
      </span>
    </summary>
    {open && <WriterOptions {...props} />}
    {kind === "titleWriter" && <label className="block">
      {t("settingsItem.threadTitleInstructions")}
      <textarea className={field + " mt-1 block w-full resize-y"} rows={2} data-testid="setting-threadTitleInstructions"
        maxLength={800} placeholder={t("writer.example")} aria-invalid={invalid !== null}
        value={invalid ?? (typeof settings.threadTitleInstructions === "string" ? settings.threadTitleInstructions : "")}
        onChange={(event) => {
          const value = event.target.value;
          if (instructions(value) === null) return setInvalid(value);
          setInvalid(null);
          change({ threadTitleInstructions: value || undefined });
        }} />
      {invalid !== null && <span role="alert">{t("writer.instructionsBad")}</span>}
    </label>}
  </details>;
}
