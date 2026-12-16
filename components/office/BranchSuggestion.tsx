"use client";

import { useState } from "react";
import type { AppSettings } from "@/lib/types";
import type { Office, OfficeRun } from "@/lib/office/types";
import { useTranslation } from "@/lib/i18n";
import { isRunCurrent, loadOffices } from "@/lib/office/store";
import { projectTarget, sameProjectTarget } from "@/lib/project-preferences";
import { projectWorktree } from "@/lib/project-worktree";
import { effectiveWriters } from "@/lib/project-writer";
import { loadSettings } from "@/lib/storage";
import { sameWriter, writerFor } from "@/lib/short-text";
import { branchMode, branchCandidate, branchNamePrompt, localBranchName } from "@/lib/worktree-naming";
import { ShortTextDialog } from "../ShortTextDialog";

type Props = {
  office: Office; run: OfficeRun; settings: AppSettings; title: string; name: string;
  ready: boolean; onChange: (value: string) => void;
};

export function BranchSuggestion({ office, run, settings, title, name, ready, onChange }: Props) {
  const { t, locale } = useTranslation();
  const [editing, setEditing] = useState<{
    source: Office; run: OfficeRun; settings: AppSettings; title: string; name: string; prompt: string;
  }>();
  const mode = branchMode(settings);
  if (mode === "static" && !editing) return null;
  const prompt = branchNamePrompt(settings, title, locale);
  const writer = writerFor(settings, "branch");
  const local = localBranchName(title);
  const blocked = !ready || !prompt || (!writer && (!local || mode === "custom"));
  const unchanged = () => {
    if (!ready || !editing || office !== editing.source || run !== editing.run || title !== editing.title ||
        name !== editing.name || !isRunCurrent(run.officeId)) return false;
    const target = projectTarget(office);
    if (!target || !sameProjectTarget(target, loadOffices())) return false;
    const shared = loadSettings();
    const saved = projectWorktree(target.root, shared);
    return !!saved && saved.worktreePrefix === editing.settings.worktreePrefix &&
      branchMode(saved) === branchMode(editing.settings) &&
      branchNamePrompt(saved, editing.title, locale) === editing.prompt &&
      sameWriter(writerFor(effectiveWriters(shared, target.root), "branch"), writerFor(editing.settings, "branch"));
  };
  return <div className="space-y-1">
    <button data-branch-suggest type="button" disabled={blocked}
      className="rounded-md py-1 font-medium underline underline-offset-4 disabled:opacity-50"
      onClick={() => setEditing({ source: office, settings, run, title, name, prompt })}>
      {t("branch.regenerate")}
    </button>
    {!prompt && title.trim() ? <p>{t("branch.missing")}</p> :
      !writer ? <p>{t(mode === "custom" ? "branch.customNeedsAI" : "branch.local", { name: t("settingsItem.changeWriter") })}</p> :
      <p>{t(title.trim() ? "branch.postfix" : "branch.noText")}</p>}
    {editing && <ShortTextDialog purpose="branch" root={editing.source.workspace}
      current={editing.name || "chat"} initial={localBranchName(editing.title)}
      prompt={editing.prompt} writer={writerFor(editing.settings, "branch")} normalize={branchCandidate}
      unchanged={unchanged} close={() => setEditing(undefined)}
      accept={(value) => { onChange(value); return true; }} />}
  </div>;
}
