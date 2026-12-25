"use client";

import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { agentName } from "@/lib/office/agents";
import { jobViews, type JobView } from "@/lib/office/job-view";
import { shareable } from "@/lib/office/shareable";
import type { Office, OfficeRun } from "@/lib/office/types";

/**
 * 同じ会話の中の仕事の一覧（2026-12-21）。仕事が2件以上あるか、止めた仕事が残っているときだけ出す。
 * 仕事ごとに題・状態・待っている担当を出し、その仕事だけを取り消せる（ほかの仕事は止めない）。
 * 取り消しは2段階（押したあと「取り消す」をもう一度）。選ぶボタンと取り消すボタンは入れ子にしない。
 */
export function JobList({ office, run, onCancel }: { office: Office; run: OfficeRun; onCancel: (jobId: string) => void }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState<string | null>(null);
  const views = jobViews(run, office);
  if (!views.length) return null;
  const title = (v: JobView) => !v.title ? t("jobs.untitled") : v.titlePrivate || !shareable(v.title) ? t("jobs.privateTitle") : v.title;
  const names = (ids: string[]) => ids.map((id) => agentName(office, office.staff.find((s) => s.id === id))).join(t("jobList.separator"));
  return (
    <section aria-label={t("jobList.label")} data-job-list="" className="flex flex-col gap-1 text-[13px]">
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {views.map((v) => (
          <li key={v.id} data-job={v.id} data-job-state={v.state} aria-current={v.current ? "true" : undefined}
            className={`flex min-h-[60px] items-center gap-2 rounded-lg px-[10px] py-1 ${v.current ? "border-l-2 border-current bg-black/5 dark:bg-white/10" : "border-l-2 border-transparent"}`}>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="truncate font-semibold" title={title(v)}>{title(v)}</span>
              <span className="truncate text-[11px] opacity-75" role="status">
                {t(`jobList.state.${v.state}`, { names: names(v.waitingFor), n: v.reports })}
              </span>
            </div>
            {v.canCancel && (asking === v.id ? (
              <span className="flex shrink-0 items-center gap-1">
                <button type="button" className="rounded px-2 py-1 text-[12px] underline focus-visible:outline focus-visible:outline-2"
                  onClick={() => { setAsking(null); onCancel(v.id); }}>{t("jobList.cancelConfirm")}</button>
                <button type="button" className="rounded px-2 py-1 text-[12px] focus-visible:outline focus-visible:outline-2"
                  onClick={() => setAsking(null)}>{t("jobList.keep")}</button>
              </span>
            ) : (
              <button type="button" className="shrink-0 rounded px-2 py-1 text-[12px] focus-visible:outline focus-visible:outline-2"
                aria-label={t("jobList.cancelLabel", { title: title(v) })} onClick={() => setAsking(v.id)}>{t("jobList.cancel")}</button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
