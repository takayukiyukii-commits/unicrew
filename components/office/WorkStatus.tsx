"use client";

import { useEffect, useMemo, useState } from "react";
import { summarizeProgress } from "@/lib/progress-text";
import { agentName } from "@/lib/office/agents";
import { toolBlocks } from "@/lib/office/engine";
import { useOfficeT } from "@/lib/office/i18n";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { askedAt, formatWorkTime, workSince } from "@/lib/office/work-view";
import { AgentIcon } from "./AgentIcon";

/** 毎秒変わるのはこの文字だけ。会話の行は描き直さず、読み上げにも毎秒は話させない。 */
function Ticking({ since }: { since: number }) {
  const { locale } = useOfficeT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span aria-hidden="true" data-work-time="" className="whitespace-nowrap tabular-nums"> · {formatWorkTime(Math.max(0, now - since), locale)}</span>;
}

export function WorkTime({ since }: { since?: number | null }) {
  // 数え始めが変わったら作り直し、前の時刻との差を一瞬も出さない。
  return typeof since === "number" ? <Ticking key={since} since={since} /> : null;
}

/** 依頼を受ける AI が、いま何をしているか・何分たったか・段取りのどこか。 */
export function WorkStatus({ office, run, lead }: { office: Office; run: OfficeRun; lead: Staff }) {
  const { t } = useOfficeT();
  const state = run.staff[lead.id];
  const tools = state?.tools;
  const plan = useMemo(() => tools ? summarizeProgress(toolBlocks({ tools })).plan : null, [tools]);
  const working = state?.status === "working";
  const doing = working ? state.bubble : state?.status === "waiting"
    ? run.awaiting.length ? t("boss.waitOthers") : state.bubble : null;
  const name = agentName(office, lead);
  return <span data-work-status="" className="min-w-0 break-words">
    <AgentIcon provider={lead.provider} />{doing ? `${name} · ${doing}` : t("boss.busy", { lead: name })}
    <WorkTime since={workSince(askedAt(run), run.log.findLast((m) => m.kind === "lead")?.at, working ? state.turnAt : undefined)} />
    {plan && <span className="whitespace-nowrap"> · {t("boss.plan", { done: plan.done, total: plan.total })}</span>}
  </span>;
}
