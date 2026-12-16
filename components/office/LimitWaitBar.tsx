"use client";

import { useClock } from "@/components/TimeFormat";
import { AgentIcon } from "./AgentIcon";

import { askUser } from "@/lib/ask-user";
import { agentName, agentTitle } from "@/lib/office/agents";
import { useEffect, useState } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { withRoutineTurn } from "@/lib/routine-delivery";
import { canContinue, GRACE_MINUTES, limitSource, noticeUntil, planLimitWait, validFollowUp, waitStatus, type LimitWait } from "@/lib/office/limit-wait";
import type { Office, OfficeRun } from "@/lib/office/types";

type Props = {
  office: Office;
  run: OfficeRun;
  auth: string;
  enabled: boolean;
  edit: (run: OfficeRun, next?: LimitWait) => boolean;
  deliver: (id: string) => Promise<"windows" | "unsaved" | "changed" | "claimed">;
};

export function LimitWaitBar({ office, run, auth, enabled, edit, deliver }: Props) {
  const { t } = useOfficeT();
  const clock = useClock();
  const [now, setNow] = useState(() => Date.now());
  const [text, setText] = useState(() => t("limit.proposal"));
  const [issue, setIssue] = useState<"windows" | "unsaved" | "changed" | "invalid" | null>(null);
  useEffect(() => { setNow(Date.now()); }, [run.limits, run.limitWait]);
  const wait = run.limitWait;
  const source = wait?.source ?? limitSource(office);
  const lead = office.staff.find((s) => s.lead);
  const provider = !wait && lead && lead.provider === source ? agentName(office, lead) : agentTitle(source);
  const until = wait?.until ?? noticeUntil(office, run, now);
  const status = wait && waitStatus(wait, office, run, auth, now);
  const blocked = issue === "unsaved" || issue === "changed";
  const ready = status === "due" && enabled && !blocked;
  useEffect(() => {
    if (!until || status === "expired" || status === "ready" || status === "claimed") return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const clock = Date.now();
      setNow(clock);
      if (ready && wait) {
        try {
          const result = await deliver(wait.id);
          if (!disposed) setIssue(result === "claimed" ? null : result);
        } catch (err) {
          console.warn("利用枠の更新後の予約を確認できませんでした", err);
          if (!disposed) setIssue("unsaved");
        }
      }
      if (!disposed) timer = setTimeout(tick, clock < until ? Math.min(15000, until - clock) : 10000);
    };
    void tick();
    return () => { disposed = true; clearTimeout(timer); };
  }, [until, status, ready, wait, deliver]);

  if (!wait && !until) return null;
  const queued = !wait && !!run.pending?.length;
  const time = clock.date(until, "full");
  const allowed = typeof navigator !== "undefined" && !!navigator.locks && canContinue(office, run, auth);
  async function plan(send: boolean) {
    if (send && !validFollowUp(text)) { setIssue("invalid"); return; }
    const next = planLimitWait(office, run, auth, Date.now(), send ? text : undefined);
    if (!next || next.until !== until) { setIssue("changed"); return; }
    if (send && !await askUser(t("limit.confirm", {
      provider, name: office.name, folder: office.workspace ?? "", time, text: text.trim(), n: GRACE_MINUTES,
    }))) return;
    try {
      const save = () => edit(run, next) ? null : "unsaved" as const;
      setIssue(send ? await withRoutineTurn((opened) =>
        opened?.filter((id) => id === office.id).length === 1 ? save() : "windows" as const) : save());
    } catch (err) {
      console.warn("利用枠の予約を保存できませんでした", err);
      setIssue("unsaved");
    }
  }

  return (
    <section className="max-h-[40vh] shrink-0 overflow-y-auto border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950"
      aria-label={t("limit.title")}>
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className="flex-1 basis-56 font-semibold">
          <AgentIcon provider={source} />{t(status ? `limit.${status}` : "limit.full", { provider, time, n: GRACE_MINUTES })}
        </span>
        {wait ? <button type="button" className="font-bold underline disabled:opacity-50"
          disabled={!!wait.claimedAt && run.busy}
          onClick={() => setIssue(edit(run) ? null : "unsaved")}>
          {t(wait.claimedAt || status === "ready" ? "limit.dismiss" : "limit.cancel")}
        </button> : !queued && <button type="button" className="font-bold underline" onClick={() => void plan(false)}>{t("limit.rest")}</button>}
      </div>
      {wait?.send && !wait.claimedAt && <details className="mt-1">
        <summary className="cursor-pointer">{t("limit.show")}</summary>
        <p className="break-all">{wait.send.target.name} · {wait.send.target.workspace}</p>
        <p className="whitespace-pre-wrap break-words">{wait.send.text}</p>
      </details>}
      {queued && <p className="mt-1">{t("limit.queued")}</p>}
      {!wait && !queued && <details className="mt-1">
        <summary className="cursor-pointer font-medium underline">{t("limit.once")}</summary>
        {allowed ? <>
          <p className="my-2">{t("limit.help", { n: GRACE_MINUTES })}</p>
          <p className="mb-1 break-all">{office.name} · {office.workspace}</p>
          <textarea aria-label={t("limit.text")} value={text} rows={2} maxLength={4000}
            onChange={(e) => { setText(e.target.value); setIssue(null); }}
            className="w-full resize-y rounded border border-amber-300 bg-white p-2 text-slate-900" />
          <button type="button" className="mt-1 rounded-md bg-slate-800 px-3 py-1.5 font-medium text-white"
            onClick={() => void plan(true)}>{t("limit.schedule")}</button>
        </> : <p className="mt-1">{t(run.usage.budgetStopped ? "budget.manual" : "limit.unavailable", { provider })}</p>}
      </details>}
      {issue && <p role="alert" className="mt-1 text-red-800">{t(`limit.${issue}`)}</p>}
      {blocked && status === "due" && <button type="button" className="mt-1 underline" onClick={() => setIssue(null)}>{t("limit.retry")}</button>}
    </section>
  );
}
