"use client";

import { useRef, useState } from "react";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { showToast } from "@/lib/toast";
import type { ReviewPage } from "@/lib/office/github-review";
import { changeTopic, getTopic, type Topic, type TopicSource } from "@/lib/office/github-topic";
import { canMergeNow, defaults, mergeChoice, mergeMethods, mergeOptions, mergeTarget, rememberMerge, type MergeMode, type MergeOptions } from "@/lib/office/github-merge";
import type { GitHubChangeState } from "./GitHubActions";

const field="w-full min-w-0 rounded-md border border-current/20 bg-[var(--color-bg)] p-1.5 text-xs";
const button="justify-self-start rounded-lg border border-current/20 px-3 py-1.5 font-semibold hover:bg-current/5 disabled:opacity-50";
const modes:MergeMode[]=["now","auto","queue"];

export function GitHubMerge({page,source,busy,onSending}:{
  page:ReviewPage;source:TopicSource;busy:boolean;onSending:GitHubChangeState["onSending"];
}){
  const {t,locale}=useOfficeT();
  const [seen,setSeen]=useState<{topic:Topic;expires:number}>();
  const [options,setOptions]=useState<MergeOptions>(defaults);
  const [mode,setMode]=useState<MergeMode>("now");
  const [status,setStatus]=useState<OfficeKey>();
  const [locked,setLocked]=useState(false);
  const pending=useRef(false);
  const region=useRef<HTMLDetailsElement>(null);
  const {subject,viewer}=page.data;
  if(!subject.head || subject.fork!==false || subject.closed || subject.isDraft!==false || !page.data.changesAvailable) return null;
  const number=subject.number;
  const repo=source.project.repo;
  const topic=seen?.topic;
  const check=async()=>{
    if(pending.current || busy || locked) return;
    pending.current=true;
    setStatus(undefined);
    setSeen(undefined);
    onSending(true);
    try{
      const latest=await getTopic(source,{kind:"pull",number});
      if(!region.current?.closest("dialog[open]") || !mergeTarget(source,page,latest)){
        setLocked(true);
        setStatus("merge.stale");
        return;
      }
      setOptions(mergeOptions(repo,viewer));
      setMode("now");
      setSeen({topic:latest,expires:Date.now()+90_000});
    }catch{
      setStatus("github.query");
    }finally{
      pending.current=false;
      onSending(false);
    }
  };
  const request=async()=>{
    if(!seen || !topic || pending.current || busy || locked || !region.current?.closest("dialog[open]") ||
      !mergeTarget(source,page,topic) || (mode==="now" && !canMergeNow(topic))) return;
    if (Date.now()>=seen.expires){
      setStatus("merge.expired");
      setSeen(undefined);
      return;
    }
    const choice=mergeChoice(mode,options);
    const target={kind:"pull" as const,number,revision:topic.revision};
    pending.current=true;
    setStatus(undefined);
    onSending(true);
    let sent=false;
    try{
      const result=await changeTopic(source,choice,target,locale==="en",Date.now()+60_000);
      if (result.sent===false){setStatus("ghAct.cancel");return;}
      if(result.sent!==true || result.number!==number || result.url?.toLowerCase()!==subject.url.toLowerCase()) throw Error("GITHUB_UNCERTAIN");
      sent=true;
      if(!rememberMerge(repo,viewer,choice)) showToast(t("merge.store"),"error");
    }catch(error){
      const code=error instanceof Error?error.message:String(error);
      setStatus(code==="GITHUB_OPERATION" ? "ghAct.invalid" : code==="GITHUB_SUBJECT_CHANGED" ||
        code==="BRANCH_CHANGED" ? "merge.stale" : "ghAct.unknown");
      setLocked(true);
      setSeen(undefined);
    }finally{
      pending.current=false;
      onSending(false,sent);
    }
  };
  return <details ref={region} data-merge-panel className="min-w-0">
    <summary className="cursor-pointer py-1 font-semibold">{t("merge.open")}</summary>
    <div className="mt-1 grid min-w-0 gap-2 [overflow-wrap:anywhere]">
      <p>{t("merge.help")}</p>
      <button type="button" data-merge-read disabled={busy||locked} className={button} onClick={()=>void check()}>{t("merge.read")}</button>
      {status && <p role="status">{t(status)}</p>}
      {topic && <fieldset disabled={busy||locked} className="grid min-w-0 gap-2">
        <p dir="ltr"><bdi>@{viewer}</bdi> · <bdi>{repo} #{number}</bdi></p>
        <p dir="ltr"><bdi>{topic.subject.headRefName}</bdi> <code>{subject.head.slice(0,10)}</code>
          {" → "}<bdi>{topic.subject.baseRefName}</bdi> <code>{topic.subject.baseRefOid?.slice(0,10)}</code></p>
        <p>{t("merge.count",{count:topic.totalChecks})} · <bdi>{[topic.rollup,topic.subject.mergeable,topic.subject.reviewDecision].filter(Boolean).join(" · ")}</bdi></p>
        <label>{t("merge.when")}
          <select data-merge-mode className={field} value={mode} onChange={e=>setMode(modes[e.currentTarget.selectedIndex])}>
            {modes.map(value=><option value={value} key={value}>{t(("merge."+value) as `merge.${MergeMode}`)}</option>)}
          </select>
        </label>
        {mode==="queue"?<p>{t("merge.queueHint")}</p>:<>
          <label>{t("merge.method")}
            <select data-merge-method className={field} value={options.method}
              onChange={e=>setOptions({...options,method:mergeMethods[e.currentTarget.selectedIndex]})}>
              {mergeMethods.map(value=><option value={value} key={value}>{t(("merge."+value) as `merge.${typeof value}`)}</option>)}
            </select>
          </label>
          {options.method!=="rebase" && <>
            <label className="flex items-start gap-2">
              <input type="checkbox" data-merge-credits checked={options.removeAgentCredits}
                onChange={e=>setOptions({...options,removeAgentCredits:e.target.checked})}/>
              {t("merge.credits")}
            </label>
            {options.removeAgentCredits && <p>{t("merge.creditHint")}</p>}
          </>}
          <p>{t("merge.choice")}</p>
        </>}
        <p>{t(mode==="now"?(canMergeNow(topic)?"merge.timing":"merge.notNow"):"merge.later")}</p>
        <button type="button" data-merge-send className={button} disabled={busy||locked||(mode==="now" && !canMergeNow(topic))}
          onClick={()=>void request()}>{t("merge.check")}</button>
      </fieldset>}
    </div>
  </details>;
}
