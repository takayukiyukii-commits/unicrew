"use client";

import { useRef, useState } from "react";
import { Target } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { showToast } from "@/lib/toast";
import { useOfficeT } from "@/lib/office/i18n";
import { goalChecks, goalCommand, goalLength, startGoal, validObjective, withinGoalLimit, type GoalAction } from "@/lib/office/local-goal";
import { requestTarget } from "@/lib/office/paused-requests";
import { tokenBudgets, totalTokens } from "@/lib/office/token-budget";
import type { Office, OfficeRun } from "@/lib/office/types";

export type GoalReview = { officeId: string; draft: string; body: string; target:string };
type Props = {
  office:Office; run:OfficeRun; review:GoalReview|null; limit?:number; text:string;
  controls?: (action:GoalAction)=>boolean; ready:boolean; picked:boolean;
  close:(clear:boolean)=>void; pause:()=>void;
};
const button="rounded-lg border border-current/20 px-3 py-1.5 font-semibold hover:bg-current/5 disabled:opacity-60";

export function LocalGoalPanel({office,run,review,limit,text,controls,ready,picked,close,pause}:Props) {
  const {t,locale}=useOfficeT();
  const g=run.localGoal;
  const budgets=tokenBudgets.filter(n=>withinGoalLimit(n,limit));
  const [chosen,setChosen]=useState<number>(50000);
  const [objective,setObjective]=useState(()=>review&&goalCommand(review.body)==="set"?review.body.trim():"");
  const [expanded,setExpanded]=useState(!!review);
  const group=useRef<HTMLElement>(null);
  const budget=budgets.includes(chosen as typeof tokenBudgets[number])?chosen:budgets.at(-1)!;
  if (!review && !g) return null;
  const here=!!review && office.id===review.officeId && text===review.draft;
  const action:GoalAction=g?{action:"resume",goal:g}:{action:"set",objective:objective.trim(),budget};
  const problem=review&&!here ? "goal.reopen" : review && review.target!==requestTarget(office) ? "goal.changed" : picked ? "goal.pick" :
    !ready || !controls ? "goal.notReady" : !g && !validObjective(objective.trim()) ? "goal.invalid" :
    !startGoal(office,run,action,limit) ? "goal.changed" : null;
  const resumable=g && ["paused","usage_limited","blocked"].includes(g.status);
  const evidence=g?.lastCheck && run.log.find(m=>m.kind==="lead" && m.id===g.lastCheck)?.text;
  const apply=(change:GoalAction) => {
    if (!controls?.(change)) return showToast(t("goal.changed"),"error");
    setExpanded(false);
    close(here);
  };
  const clear=async() => {
    const current=group.current;
    if (!g || !current || !await askUser(t("goal.clearConfirm")) || !current.isConnected) return;
    apply({action:"clear",goal:g});
  };
  return <section ref={group} data-local-goal={g?.status??"review"} aria-label={t("goal.title")}
    className="my-1 min-w-0 rounded-xl border border-current/15 px-3 py-2 text-xs text-[var(--crew-ink)]">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left font-semibold"
        aria-expanded={expanded} data-goal-details onClick={()=>setExpanded(v=>!v)}>
        <Target aria-hidden size={16} className="shrink-0 text-[var(--crew-focus)]"/>
        <span className="min-w-0 [overflow-wrap:anywhere]">{g?t(("goal."+g.status) as `goal.${typeof g.status}`):t("goal.title")}
          {g && <span className="block text-[11px] font-normal opacity-80">{t("goal.meter",{used:totalTokens(g).toLocaleString(locale),
            limit:g.budget.toLocaleString(locale),time:Math.floor(g.activeMs/1000),checks:g.checks})}</span>}
        </span>
      </button>
      {g?.status==="active" && run.busy && <button type="button" data-goal-pause className={button} onClick={pause}>{t("goal.pause")}</button>}
      {review && <button type="button" className={button} onClick={()=>close(false)}>{t("goal.close")}</button>}
    </div>
    {expanded && <div className="mt-2 max-h-[min(32dvh,16rem)] space-y-2 overflow-y-auto [overflow-wrap:anywhere]">
      {g ? <>
        <p className="whitespace-pre-wrap">{g.objective}</p>
        {evidence && <details><summary className="cursor-pointer font-semibold">{t("goal.evidence")}</summary>
          <p className="mt-1 whitespace-pre-wrap">{evidence}</p></details>}
        {g.status==="active" && !run.busy && <p>{t("goal.ask")}</p>}
      </> : <>
        <label className="block font-semibold">{t("goal.input")}
          <textarea value={objective} rows={2} maxLength={goalLength} data-goal-objective
            onChange={e=>setObjective(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-current/20 bg-transparent px-2 py-1.5 text-sm font-normal"/>
        </label>
        <label className="flex flex-wrap items-center gap-2">{t("goal.cap")}
          <select data-goal-budget className="rounded-lg border border-current/20 bg-transparent px-2 py-1"
            value={budget} onChange={e=>setChosen(Number(e.target.value))}>
            {budgets.map(n=><option key={n} value={n}>{n.toLocaleString(locale)}</option>)}
          </select>
        </label>
      </>}
      {(!g||resumable) && <>
        <p>{t("goal.hint")}</p><p>{t("goal.warning",{n:goalChecks})}</p>
        {problem && (g || problem!=="goal.invalid" || objective.length>0) && <p role="status">{t(problem)}</p>}
      </>}
      <div className="flex flex-wrap items-center gap-2 pb-1">
        {(!g||resumable) && <button type="button" data-goal-apply disabled={!!problem}
          className={button+" text-[var(--crew-focus)]"} onClick={()=>apply(action)}>{t(g?"goal.resume":"goal.start")}</button>}
        {g && g.status!=="active" && <button type="button" data-goal-clear disabled={!controls}
          className={button} onClick={()=>void clear().catch(()=>showToast(t("goal.changed"),"error"))}>{t("goal.clear")}</button>}
      </div>
    </div>}
  </section>;
}
