"use client";

import { useEffect, useMemo, useState } from "react";
import { summarizeProgress } from "@/lib/progress-text";
import { agentName } from "@/lib/office/agents";
import { staffDisplayName } from "@/lib/office/job-name";
import { toolBlocks } from "@/lib/office/engine";
import { useOfficeT } from "@/lib/office/i18n";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { askedAt, formatWorkTime, workSince } from "@/lib/office/work-view";
import { AgentIcon } from "./AgentIcon";
import { activeTask } from "@/lib/office/provider-tasks";

/** 裏で動かしているコマンドの内容や管理番号は出さない。 */
export function ProviderWork({ run, stop }: { run: OfficeRun; stop?: () => void }) {
  const { t } = useOfficeT();
  const jobs = Object.values(run.staff).flatMap(state => state.providerTasks?.filter(activeTask) ?? []);
  if (!jobs.length) return null;
  return <div data-provider-work="" className="flex flex-wrap items-center gap-2 text-xs">
    <span role="status">{t("providerTask.working", { n: jobs.length })}
      {jobs.some(job => job.wait === "user") && <> · {t("providerTask.user")}</>}</span>
    {stop && !run.busy && !run.permissions.length && !run.approval &&
      <button type="button" className="underline" onClick={stop}>{t("providerTask.stop")}</button>}
  </div>;
}

/** 毎秒変わるのはこの文字だけ。会話の行は描き直さず、読み上げにも毎秒は話させない。 */
function Ticking({ since, activity, target }: { since: number; activity?: number; target?: string }) {
  const { locale, t } = useOfficeT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{activity !== undefined && now - activity >= 300_000 &&
    <span data-quiet="" role="status"> · {target && target + " · "}{t("boss.quiet")}</span>}<span aria-hidden="true" data-work-time="" className="whitespace-nowrap tabular-nums"> · {formatWorkTime(Math.max(0, now - since), locale)}</span></>;
}

export function WorkTime({ since, activity, target }: { since?: number | null; activity?: number; target?: string }) {
  // 数え始めが変わったら作り直し、前の時刻との差を一瞬も出さない。
  return typeof since === "number" ? <Ticking key={since} since={since} activity={activity} target={target} /> : null;
}

// 途中報告は本文の履歴から確認し、送信中の状態や承認には手を加えない。
export function lastActivity(run: OfficeRun, staff: Staff) {
  const state = run.staff[staff.id];
  if (state?.status !== "working" || !state.activityAt) return;
  const rows = staff.lead ? run.log : run.threads?.[staff.id];
  return Math.max(state.activityAt, rows?.findLast(row => !!row.publication)?.at ?? 0);
}

/** 依頼を受ける AI が、いま何をしているか・何分たったか・段取りのどこか。 */
export function WorkStatus({ office, run, lead }: { office: Office; run: OfficeRun; lead: Staff }) {
  const { t, locale } = useOfficeT();
  const state = run.staff[lead.id];
  const tools = state?.tools;
  const plan = useMemo(() => tools ? summarizeProgress(toolBlocks({ tools })).plan : null, [tools]);
  const working = state?.status === "working";
  const doing = working ? state.bubble : state?.status === "waiting"
    ? run.awaiting.length ? t("boss.waitOthers") : state.bubble : null;
  const name = agentName(office, lead);
  const oldest = office.staff.flatMap(s => {
    if (!run.awaiting.includes(s.id)) return [];
    const at = lastActivity(run, s);
    return at === undefined ? [] : [{ at, name: staffDisplayName(office, run, s, locale) }];
  }).sort((a, b) => a.at - b.at)[0];
  return <span data-work-status="" className="min-w-0 break-words">
    <AgentIcon provider={lead.provider} />{doing ? `${name} · ${doing}` : t("boss.busy", { lead: name })}
    <WorkTime target={oldest?.name} activity={oldest?.at ?? lastActivity(run, lead)} since={workSince(askedAt(run), run.log.findLast((m) => m.kind === "lead" && !m.publication)?.at, working ? state.turnAt : undefined)} />
    {plan && <span className="whitespace-nowrap"> · {t("boss.plan", { done: plan.done, total: plan.total })}</span>}
  </span>;
}
