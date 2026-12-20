"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { inspectHome, sameHome, validTask, type Home } from "@/lib/office/device-capacity";
import { acceptJob, assignJob, checkJob, chooseWeight, clearDelivery, declineJob, discardRoute,
  findPCs, jobs, maintainJobs, watchJobs, weightHere } from "@/lib/office/device-jobs";
import { ownerContext, ownerStatus } from "@/lib/office/owner-link";

const button="min-h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-3 py-2 text-xs hover:bg-[var(--color-surface)] disabled:opacity-50";
const input="block w-full min-h-10 mt-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] p-2 text-sm";
const hint="text-xs leading-5 text-[var(--color-muted)]";
const choice=["deviceJob.off","deviceJob.low","deviceJob.normal","deviceJob.high"];
const ai=(home:Home)=>[home.provider==="codex"?"Codex":"Claude",home.model].join(" · ");

export function useJobListener(){useEffect(maintainJobs,[])}

export function DeviceJobStatus(){
  const {t}=useTranslation();
  const {incoming:job,notice,sent,busy}=useSyncExternalStore(watchJobs,jobs,jobs);
  const home=inspectHome();
  const [asking,wait]=useState(false);
  const locked=!!busy||!!ownerStatus().busy||asking;
  const folder=ownerContext()?.office.workspace;
  async function accept(){
    if(!job||!folder||locked)return;
    wait(true);
    try{
      const message=[t("deviceJob.receive",{name:job.sender}),ai(job.home),folder,job.task.title,job.task.text,t("deviceJob.confirm")];
      if(await askUser(message.join("\n\n")))await acceptJob(job);
    }finally{wait(false)}
  }
  const tracking=sent&&sent.host===ownerStatus().profile?.host;
  if(!job&&!tracking&&!notice)return null;
  return <section data-job-progress="" className="space-y-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm [overflow-wrap:anywhere]">
    {job&&home&&sameHome(job.home,home)&&<>
      <h3 className="font-semibold">{t("deviceJob.receive",{name:job.sender})}</h3>
      <p>{ai(job.home)}</p>
      <p className={hint}>{t("deviceJob.destination")}　{folder}</p>
      <p className="font-semibold">{job.task.title}</p>
      <p className="max-h-48 overflow-auto whitespace-pre-wrap">{job.task.text}</p>
      <p className={hint}>{t("deviceJob.confirm")}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" data-job-refuse="" className={button} disabled={locked} onClick={declineJob}>{t("deviceJob.reject")}</button>
        <button type="button" data-job-accept="" className={button} disabled={locked} onClick={()=>void accept()}>{t("deviceJob.start")}</button>
      </div>
    </>}
    {tracking&&<p role="status" data-job-result={sent.result}>{t("deviceJob."+sent.result,{name:sent.label})}</p>}
    {tracking&&sent.result==="missing"&&<button type="button" data-job-check="" className={button}
      disabled={locked||sent.checking||sent.until<=Date.now()} onClick={()=>void checkJob()}>{t("deviceJob.retry")}</button>}
    {notice&&<p role="status" data-job-notice={notice}>{t("deviceJob."+notice)}</p>}
    {(notice||(tracking&&sent.result!=="pending"))&&<button type="button" data-job-dismiss="" disabled={locked||sent?.checking}
      className={button} onClick={clearDelivery}>{t("deviceJob.dismiss")}</button>}
  </section>
}

export function DeviceJobs(){
  const {t}=useTranslation();
  const {route,busy,incoming,sent}=useSyncExternalStore(watchJobs,jobs,jobs);
  const submitted=ownerStatus().busy;
  const [name,title]=useState("");
  const [body,write]=useState("");
  const [error,show]=useState("");
  const [asking,wait]=useState(false);
  const here=inspectHome();
  const enabled=here&&!!ownerContext()?.move?.ready;
  const task={title:name.trim().normalize("NFC"),text:body.trim()};
  const locked=!!busy||!!submitted||asking||!!incoming;
  const plan=route&&sameHome(route.home,here)&&route.task.title===task.title&&route.task.text===task.text?route:undefined;
  const result=plan?.rows[0];
  const label=(peer?:{label:string;link:string|null})=>peer?peer.label+" · "+peer.link?.slice(-6):t("deviceJob.local");
  const destination=label(result?.peer);
  const selected=t("deviceJob.selected",{name:destination});
  async function check(){
    const current=ownerContext();
    if(!current||locked)return;
    show("");
    discardRoute();
    if(!validTask(task,current.office)){show("deviceJob.bad");return}
    try{if(!await findPCs(task))show("deviceJob.failed")}
    catch{show("deviceJob.failed")}
  }
  async function start(){
    if(!plan||!result||locked)return;
    wait(true);
    try{
      const review=[selected,ai(plan.home),task.title,task.text,t("deviceJob.confirm")];
      if(await askUser(review.join("\n\n"))){
        if(jobs().route!==plan||plan.until<=Date.now()){show("deviceJob.expired");return}
        await assignJob(plan);
        if(jobs().sent||jobs().notice==="started"){title("");write("")}
      }
    }finally{wait(false)}
  }
  return <details data-device-jobs="" className="space-y-3 border-t border-[var(--color-border)] pt-3 text-xs leading-5 [overflow-wrap:anywhere]">
    <summary className="cursor-pointer text-sm font-medium">{t("deviceJob.title")}</summary>
    <p>{t("deviceJob.guide")}</p><p>{t("deviceJob.requirements")}</p>
    {here&&<>
      <p>{ai(here)}</p>
      <label className="block">{t("deviceJob.preference")}
        <select className={input} data-job-weight="" value={weightHere(here)} disabled={locked}
          onChange={e=>chooseWeight(here,Number(e.target.value))}>
          {choice.map((c,i)=><option key={c} value={i}>{t(c)}</option>)}
        </select>
      </label>
      <p className={hint}>{t("deviceJob.consent")}</p>
      {!ownerStatus().share&&!sent&&<>
        <label className="block">{t("deviceJob.task")}
          <input className={input} data-job-title="" disabled={locked} value={name} maxLength={40}
            onChange={e=>{discardRoute();title(e.target.value);show("")}}/>
        </label>
        <label className="block">{t("deviceJob.note")}
          <textarea className={input} data-job-text="" disabled={locked} value={body} rows={4} maxLength={4000}
            onChange={e=>{discardRoute();write(e.target.value);show("")}}/>
        </label>
        <p className={hint}>{t("deviceJob.sendNote")}</p>
        <button type="button" className={button} data-job-find="" disabled={locked||!enabled||!task.title||!task.text}
          onClick={()=>void check()}>{t(busy?"deviceJob.checking":"deviceJob.check")}</button>
        {!enabled&&<p role="status">{t("deviceJob.none")}</p>}
        {error&&<p role="alert">{t(error)}</p>}
        {plan&&<div className="space-y-2" data-job-plan="">
          {result?<><p data-job-selected="" className="font-semibold">{selected}</p>
            <p>{t("deviceJob.rank")}</p>
            <ol className="space-y-1">{plan.rows.map(r=><li key={r.peer?.id??"local"}>{label(r.peer)}
              <p className={hint}>{t("deviceJob.room",{cpu:r.cpu,ram:r.ram,priority:t(choice[r.weight])})}</p></li>)}</ol>
          </>:<p role="status">{t("deviceJob.none")}</p>}
          {plan.skipped>0&&<p>{t("deviceJob.skipped",{n:plan.skipped})}</p>}
          {result&&<button type="button" data-job-send="" className={button} disabled={locked}
            onClick={()=>void start()}>{t(result.peer?"deviceJob.send":"deviceJob.start")}</button>}
        </div>}
      </>}
    </>}
  </details>;
}
