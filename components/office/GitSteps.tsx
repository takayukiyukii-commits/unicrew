"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { GitCommitHorizontal, GitPullRequest, Send } from "lucide-react";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { type ApplyBranch, type BranchPlan } from "@/lib/office/branch";
import type { ChangeStatus } from "@/lib/office/change-review";
import { choices, createPull, deliveryPlan, destination, downloadPlan, pullStatus, pullText, savePlan,
  saveSelected, sendChanges, stepError, stepSource, type DeliveryPlan, type DeliveryTarget,
  type SavePlan, type StepSource } from "@/lib/office/git-steps";
import { WebLinks } from "./WebLinks";

const secondary="rounded-lg border border-slate-300 px-3 py-2 font-semibold hover:bg-slate-50 disabled:opacity-50";
const primary="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50";
const input="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm";
interface Props {
  workspace:string;
  status:ChangeStatus;
  disabled:boolean;
  refresh:()=>void;
  apply?:ApplyBranch;
}

export function GitSteps(props:Props){
  const {t}=useOfficeT();
  const [open,setOpen]=useState(false);
  const source=stepSource(props.workspace,props.status);
  if(!source)return null;
  const saving=!!props.status.paths.length;
  if(!saving&&!source.head)return null;
  return <>
    <button type="button" className={primary+" w-full"} data-git-next={saving?"save":"publish"}
      disabled={props.disabled} onClick={()=>setOpen(true)}>
      {saving?<GitCommitHorizontal size={15} aria-hidden/>:<Send size={15} aria-hidden/>}
      {t(saving?"gitStep.choose":"gitStep.destination")}
    </button>
    {open&&<StepsDialog {...props} source={source} close={changed=>{
      setOpen(false);
      if(changed)props.refresh();
    }}/>}
  </>;
}

function StepsDialog({status,disabled,apply,source,close}:Props&{source:StepSource;close:(changed:boolean)=>void}){
  const {t,locale}=useOfficeT();
  const visit=useContext(WebLinks);
  const english=locale==="en";
  const saving=!!status.paths.length;
  const [selected,setSelected]=useState(new Set<string>());
  const [title,setTitle]=useState("");
  const [save,setSave]=useState<SavePlan>();
  const [target,setTarget]=useState<DeliveryTarget>();
  const [plan,setPlan]=useState<DeliveryPlan>();
  const [download,setDownload]=useState<BranchPlan>();
  const [pull,setPull]=useState<Awaited<ReturnType<typeof pullStatus>>>();
  const [typedBranch,setTypedBranch]=useState("");
  const [body,setBody]=useState("");
  const [done,setDone]=useState<{key:OfficeKey;value:string;url?:string}>();
  const [error,setError]=useState<OfficeKey>();
  const [busy,setBusy]=useState(false);
  const [invalid,setInvalid]=useState(false);
  const node=useRef<HTMLDialogElement>(null);
  const running=useRef(false);
  const changed=useRef(false);
  const valid=useRef(true);
  const items=choices(status,selected,title);
  const main=plan?.remote.base===source.branch;
  const active=()=>!!node.current?.open&&valid.current;
  const lock=busy||disabled||invalid;
  useEffect(()=>{
    const dialog=node.current!;
    if(!dialog.open)dialog.showModal();
    return ()=>{dialog.close();};
  },[]);
  useEffect(()=>{
    if(disabled){
      valid.current=false;
      setInvalid(true);
      changed.current=true;
    }
  },[disabled]);

  // 公開や保存に失敗した場合は、再実行を勧めずに履歴を確認してもらう。
  const act=async(work:()=>Promise<void>,write=false)=>{
    if(!active()||running.current||lock)return;
    running.current=true;
    setBusy(true);
    setError(undefined);
    if(write)changed.current=true;
    try{await work();}
    catch(e){
      if(node.current?.open){
        const reason=stepError(e);
        setError(reason);
        if(write||reason==="gitStep.changed"){
          valid.current=false;
          setInvalid(true);
          changed.current=true;
        }
      }
    }finally{running.current=false;setBusy(false);}
  };
  const leave=()=>{if(!running.current)close(changed.current);};
  const submitted=(key:OfficeKey,value:string,url?:string)=>setDone({key,value,url});
  const openLink=(url:string)=>void visit(url,{},true).then(destination=>{
    if(destination==="side")leave();
  },()=>setError("github.openError"));
  const action=plan?.next;
  const existing=done?.url??pull?.existing;

  return <dialog ref={node} data-git-dialog="" aria-labelledby="git-step-title" onCancel={e=>{e.preventDefault();leave();}}
    className="fixed inset-0 m-auto max-h-[91dvh] w-[min(540px,94vw)] space-y-3 overflow-auto rounded-2xl bg-white p-4 text-left text-sm text-slate-900 shadow-xl backdrop:bg-black/30">
    <h3 className="text-base font-semibold" id="git-step-title">{t(saving?"gitStep.choose":"gitStep.destination")}</h3>
    <div className="break-all rounded-lg bg-slate-50 p-2 font-mono text-xs">
      <p><bdi>{source.workspace}</bdi></p>
      <p><bdi>{source.branch}</bdi> · {source.head??t("gitStep.first")}</p>
      {target&&<p>github.com/{target.repository} · {target.transport.toUpperCase()}</p>}
    </div>
    {done?<p role="status" data-git-done="" className="break-all rounded-lg bg-emerald-50 p-2 text-emerald-900">{t(done.key,{value:done.value})}</p>
      :saving?<>
      {!save?<fieldset disabled={lock} className="space-y-2">
        <legend>{t("gitStep.versions")}</legend>
        <div className="max-h-[34dvh] divide-y overflow-y-auto rounded-lg border">
          {status.paths.map(item=><label key={item.file} className="flex cursor-pointer items-start gap-2 p-2 text-xs">
            <input type="checkbox" data-save-file={item.file} checked={selected.has(item.file)}
              disabled={!selected.has(item.file)&&selected.size>=12}
              onChange={()=>setSelected(prev=>{
                const next=new Set(prev);
                if(next.has(item.file))next.delete(item.file);else next.add(item.file);
                return next;
              })}/>
            <span className="min-w-0 break-all"><bdi>{item.file}</bdi><br/>
              <span className="text-slate-600">{t(item.staged?item.working?"gitStep.partial":"changes.staged":"gitStep.working")}</span>
            </span>
          </label>)}
        </div>
        <label className="block">{t("gitStep.summary")}
          <input value={title} className={input} maxLength={72} data-save-title="" onChange={e=>setTitle(e.currentTarget.value)}/>
        </label>
        <button type="button" className={primary} data-save-plan="" disabled={!items}
          onClick={()=>void act(async()=>{
            if(!items)return;
            const value=await savePlan({source,title,items});
            if(active())setSave(value);
          })}>{t("gitStep.review",{n:selected.size})}</button>
      </fieldset>:<>
        <p className="break-all font-medium">{save.request.title}</p>
        <ul className="list-disc pl-5 text-xs">{save.request.items.map(row=><li key={row.file} className="break-all">
          <bdi>{row.file}</bdi> · {t(row.staged?"changes.staged":"gitStep.working")}
        </li>)}</ul>
        <p className="break-all">{t("gitStep.author",{author:save.author,committer:save.committer})}</p>
        <p className="text-xs">{t("gitStep.local")}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-save-now="" className={primary} disabled={lock}
            onClick={()=>void act(async()=>{
              const head=await saveSelected(save,english);
              if(head)submitted("gitStep.saved",head);
            },true)}>{t("gitStep.commit")}</button>
          <button type="button" className={secondary} disabled={lock} onClick={()=>setSave(undefined)}>{t("gitStep.revise")}</button>
        </div>
      </>}
    </>:<>
      {!target?<><p>{t("gitStep.localCheck")}</p>
        <button type="button" data-git-target="" className={primary} disabled={lock}
          onClick={()=>void act(async()=>{const to=await destination(source);if(active())setTarget(to);})}>{t("gitStep.localRead")}</button>
      </>:!plan?<><p>{t("gitStep.read")}</p>
        <button type="button" data-git-check="" className={primary} disabled={lock}
          onClick={()=>void act(async()=>{const value=await deliveryPlan(target);if(active())setPlan(value);})}>{t("gitStep.check")}</button>
      </>:<>
        <p className="break-all text-xs">{t("gitStep.remote",{branch:source.branch,hash:plan.remote.head??t("gitStep.new")})}</p>
        {action==="push"&&<>
          <p className="font-semibold">{t("gitStep.includes",{n:plan.commits.length,files:plan.files.length})}</p>
          <div className="max-h-48 overflow-auto rounded-lg border p-2 font-mono text-xs">
            {plan.commits.map(c=><p key={c} className="break-all">{c}</p>)}
            <ul className="mt-1">{plan.files.map(file=><li key={file} className="break-all"><bdi>{file}</bdi></li>)}</ul>
          </div>
          <p>{t("gitStep.share")}</p>
          {main&&<label className="block rounded-lg bg-amber-50 p-2 font-semibold text-amber-900">
            {t("gitStep.default",{branch:source.branch})}
            <input type="text" data-type-branch="" className={input} disabled={lock} value={typedBranch}
              onChange={e=>setTypedBranch(e.currentTarget.value)} autoComplete="off"/>
          </label>}
          <button type="button" data-push-now="" disabled={lock||main&&typedBranch!==source.branch} className={primary}
            onClick={()=>void act(async()=>{
              if(await sendChanges(plan,typedBranch,english))submitted("gitStep.pushed",source.head!);
            },true)}><Send size={15} aria-hidden/>{t("gitStep.push")}</button>
        </>}
        {(action==="pull"||action==="fetch")&&(!apply?<p>{t("gitStep.pullOther")}</p>:download?<>
          <p>{t(download.canApply?"gitStep.forward":"gitStep.pullBlocked")}</p>
          <ul className="max-h-44 overflow-y-auto font-mono text-xs">{download.files.map(f=><li key={f} className="break-all">{f}</li>)}</ul>
          {download.canApply&&<button type="button" data-pull-now="" disabled={lock} className={primary}
            onClick={()=>void act(async()=>{await apply(download);submitted("gitStep.pulled",download.commit);},true)}>{t("git.applyUpdate")}</button>}
        </>:<>
          <p>{t("gitStep.fetchInfo")}</p>
          <button type="button" data-git-fetch="" disabled={lock} className={primary} onClick={()=>void act(async()=>{
            const value=await downloadPlan(plan,active);
            if(active())setDownload(value);
          })}>{t("gitStep.fetch")}</button>
        </>)}
        {action==="current"&&<p role="status">{t("gitStep.current")}</p>}
        {action==="diverged"&&<p role="alert">{t("gitStep.diverged")}</p>}
        {action==="createPull"&&<>
          <p className="break-all">{t("gitStep.compare",{head:source.branch,base:plan.remote.base})}</p>
          {!pull?<button type="button" data-pr-check="" className={primary} disabled={lock} onClick={()=>void act(async()=>{
            const value=await pullStatus(plan,active);
            if(active())setPull(value);
          })}>{t("gitStep.findPull")}</button>:pull.existing?<p>{t("gitStep.existing")}</p>:<fieldset disabled={lock} className="space-y-2">
            <label className="block">{t("gitStep.pullTitle")}<input className={input} data-pr-name="" maxLength={200} value={title} onChange={e=>setTitle(e.currentTarget.value)}/></label>
            <label className="block">{t("gitStep.pullBody")}<textarea className={input} data-pr-body="" maxLength={1200} rows={5} value={body} onChange={e=>setBody(e.currentTarget.value)}/></label>
            <p className="text-xs">{t("gitStep.pullWarning")}</p>
            <button type="button" data-create-pull="" className={primary} disabled={!pullText(title,body)}
              onClick={()=>void act(async()=>{
                const url=await createPull(plan,pull.source,title,body,english);
                if(url)submitted("gitStep.pullCreated",url,url);
              },true)}><GitPullRequest size={15} aria-hidden/>{t("gitStep.create")}</button>
          </fieldset>}
        </>}
      </>}
    </>}
    {existing&&<button type="button" className={secondary+" break-all"} onClick={()=>openLink(existing)}>{t("github.visit")} · {existing}</button>}
    {busy&&<p role="status">{t("gitStep.wait")}</p>}
    {(error||invalid)&&<p role="alert" className="rounded-lg bg-red-50 p-2 text-red-900">{t(error??"gitStep.changed")}</p>}
    <button type="button" data-git-close="" disabled={busy} className={secondary} onClick={leave}>{t("gitStep.close")}</button>
  </dialog>;
}
