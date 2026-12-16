"use client";

import { FolderOpen } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import { beforeFirstRequest } from "@/lib/office/conversation-fork";
import { isTauri } from "@/lib/tauri";
import type { Office, OfficeRun } from "@/lib/office/types";

export type OpenWorkspace = (button: HTMLButtonElement) => void;

// T3 の persistComposerContextStrip に対応。ブランチは Git の現在の値とは限らないので明記する。
export function ComposerWorkspace({ office, run, keep, open }: {
  office: Office; run: OfficeRun; keep?: boolean; open?: OpenWorkspace;
}) {
  const { t } = useOfficeT();
  if (!open || !office.workspace || !isTauri() || (keep !== true && !beforeFirstRequest(run))) return null;
  const branch = office.worktree?.branch ?? office.localBranch?.current;
  return <div data-composer-workspace="" className="mb-1 flex min-w-0 items-center gap-2 px-1 py-1 text-xs text-[var(--crew-muted)]">
    <FolderOpen size={14} className="shrink-0" aria-hidden />
    <div className="max-h-20 min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere]">
      <div title={office.workspace}>
        {t("workspaceStrip.folder")} <bdi dir="ltr" className="select-all">{office.workspace}</bdi>
      </div>
      {branch && <div title={branch}>
        {t("workspaceStrip.branch")} <bdi dir="ltr" className="select-all">{branch}</bdi>
      </div>}
    </div>
    <button type="button" className="max-w-[48%] rounded-md px-1 py-1 font-medium text-[var(--crew-focus)] hover:underline [overflow-wrap:anywhere]"
      onClick={(event) => open(event.currentTarget)}>{t("workspaceStrip.open")}</button>
  </div>;
}
