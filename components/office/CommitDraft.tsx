"use client";

import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { tryWriteClipboard, workspaceStatus } from "@/lib/tauri";
import { loadSettings } from "@/lib/storage";
import { loadOffices } from "@/lib/office/store";
import { projectRoot, projectTarget, sameProjectTarget } from "@/lib/project-preferences";
import { effectiveWriters } from "@/lib/project-writer";
import { sameWriter, writerFor } from "@/lib/short-text";
import { commitPlan, commitSubject, sameCommitSource, sameWriting, writingStyle, type Changes } from "@/lib/git-writing";
import type { Office } from "@/lib/office/types";
import type { AppSettings } from "@/lib/types";
import { ShortTextDialog } from "../ShortTextDialog";

type Props = { office: Office; changes: Changes; settings: AppSettings; blocked: boolean };
const button = "rounded-md py-1 font-medium underline underline-offset-4 disabled:opacity-50";

export function CommitDraft({ office, changes, settings, blocked }: Props) {
  const { t, locale } = useTranslation();
  const [editing, setEditing] = useState<{ shown: Props; plan: NonNullable<ReturnType<typeof commitPlan>> }>();
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  const plan = commitPlan(settings, changes, locale);
  if (!plan) return <p className="text-xs">{t("commit.partial")}</p>;
  const root = projectRoot(office);
  const current = () => {
    if (!editing || blocked || office !== editing.shown.office || changes !== editing.shown.changes) return false;
    const target = projectTarget(office);
    if (!target || !sameProjectTarget(target, loadOffices())) return false;
    const latest = effectiveWriters(loadSettings(), root);
    return sameWriter(writerFor(latest, "commit"), writerFor(editing.shown.settings, "commit")) &&
      sameWriting(latest, editing.shown.settings);
  };
  const verify = async () => {
    if (!current() || !office.workspace) return false;
    try { return sameCommitSource(changes, await workspaceStatus(office.workspace)); }
    catch { return false; }
  };
  const writer = writerFor(settings, "commit");
  const custom = writingStyle(settings) === "custom";
  return <div className="min-w-0 space-y-1">
    <button data-commit-draft type="button" className={button} disabled={blocked}
      onClick={() => setEditing({ shown: { office, changes, settings, blocked }, plan })}>
      {t("commit.regenerate")}
    </button>
    {draft && <div className="space-y-1">
      <input data-commit-subject aria-label={t("commit.ready")} readOnly value={draft}
        onFocus={(e) => e.currentTarget.select()}
        className="w-full rounded-lg bg-[var(--color-panel)] px-2 py-2 text-[var(--color-text)]" />
      <button data-copy-subject type="button" className={button}
        onClick={async () => setNotice(await tryWriteClipboard(draft) ? "commit.copied" : "commit.failed")}>{t("common.copy")}</button>
      {notice && <span className="ms-2 text-xs" role="status">{t(notice)}</span>}
    </div>}
    {editing && <ShortTextDialog purpose="commit" root={root} current={draft}
      initial={draft || editing.plan.local} prompt={editing.plan.prompt} writer={writerFor(editing.shown.settings, "commit")}
      detail={[t("commit.count", { n: editing.plan.count }), editing.plan.strict ? t("commit.conventional") : "",
        custom && !writer ? t("commit.custom", { name: t("settingsItem.changeWriter") }) : ""].filter(Boolean).join(" ")}
      normalize={(value) => commitSubject(value, editing.plan.strict)} unchanged={current} verify={verify}
      accept={(value) => { setDraft(value); setNotice(""); return true; }} close={() => setEditing(undefined)} />}
  </div>;
}
