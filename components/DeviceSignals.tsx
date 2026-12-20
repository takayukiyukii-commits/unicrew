"use client";

import { useEffect, useState } from "react";
import { agentName } from "@/lib/office/agents";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { ownerContext, ownerStatus, refreshOwner } from "@/lib/office/owner-link";
import { assignSignal, bindingOf, disableSignal, listSignals, optionsFor, receiveSignal, signalEnabled, type Signal } from "@/lib/office/remote-signal";
import { openExternal } from "@/lib/preview-window";

const button="min-h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-3 py-2 text-xs hover:bg-[var(--color-surface)] disabled:opacity-50";

// 画面が閉じていても最新の一覧が来た時に確認する。担当の作業中は次の確認に回す。
export function useSignals(profile:unknown,open:boolean){
  const [warn,setWarn]=useState(false);
  useEffect(()=>{
    if(open||!profile){setWarn(false);return}
    void receiveSignal().then(result=>{
      if(result==="paused")setWarn(true);
    }).catch(()=>{
      console.warn("予定の合図を確認できませんでした");
      setWarn(true);
    });
  },[open,profile]);
  return warn;
}
function SignalRow({entry}:{entry:Signal}){
  const {t}=useTranslation();
  const [chosen,choose]=useState("");
  const [busy,wait]=useState(false);
  const [problem,show]=useState(false);
  const id=entry.id;
  const context=ownerContext();
  const enabled=signalEnabled();
  const rows=context&&!context.run.deviceMove&&enabled?optionsFor(context.office):[];
  const selected=rows.find(row=>row.stamp===chosen);
  const read=()=>{try{return bindingOf(id)}catch{return null}};
  const bound=read();
  const local=bound&&entry.bound;
  const assigned=rows.find(row=>row.stamp===bound?.stamp);
  const paused=entry.changed||!bound?.active||!assigned;
  const name=t("signals.id",{id:id.slice(0,8)});
  async function change(){
    if(busy||ownerStatus().busy)return;
    wait(true);
    show(false);
    try{
      if(local){
        if(!await askUser(name+"\n"+t("signals.offConfirm")))return;
        await disableSignal(id);
      }else if(!entry.bound&&selected&&context){
        const office=context.office;
        const item=selected.item;
        const message=[name,t("signals.confirm"),office.name,office.workspace,office.staff.map(s=>agentName(office,s)+" ("+s.provider+")").join("、"),item.label,item.prompt].join("\n\n");
        if(!await askUser(message))return;
        await assignSignal(id,selected.stamp);
      }
      choose("");
      await refreshOwner(true);
    }catch{show(true)}finally{wait(false)}
  }
  return <div className="space-y-2 border-t border-[var(--color-border)] py-3" data-device-signal={id}>
    <p className="font-semibold">{name} · {t("signals.waiting",{n:entry.waiting})}</p>
    {entry.bound?<p className="break-words" role="status">{!local?t("signals.other"):paused?t("signals.paused"):
      t("signals.active",{name:assigned.item.label})}</p>:enabled&&rows.length>0?<label className="block">
        {t("signals.choose")}
        <select value={selected?.stamp??""} disabled={busy} onChange={e=>choose(e.target.value)}
          className="mt-1 min-h-10 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-2">
          <option value="">{t("signals.none")}</option>
          {rows.map(row=><option key={row.stamp} value={row.stamp}>{row.item.label}</option>)}
        </select>
      </label>:<p>{t("signals.require")}</p>}
    {local&&bound?.result==="uncertain"&&<p role="alert">{t("signals.uncertain")}</p>}
    {local&&bound?.result==="sent"&&bound.at&&<p>{t("signals.last",{time:new Date(bound.at).toLocaleString()})}</p>}
    {(local||(!entry.bound&&selected))&&<button className={button} type="button" data-signal-toggle="" disabled={busy||!!ownerStatus().busy} onClick={()=>void change()}>
      {t(local?"signals.off":"signals.on")}
    </button>}
    {(bound===null||problem)&&<p role="alert">{t("signals.failed")}</p>}
  </div>;
}
export function DeviceSignals(){
  const {t}=useTranslation();
  const hooks=listSignals(ownerStatus().profile?.hooks);
  const [failed,setFailed]=useState(false);
  if(!signalEnabled()&&!hooks.length)return null;
  return <details className="space-y-3 border-t border-[var(--color-border)] pt-3 text-xs leading-5" data-device-signals="">
    <summary className="cursor-pointer text-sm font-medium">{t("signals.title")}</summary>
    <p>{t("signals.description")}</p>
    <p>{t("signals.how")}</p>
    <button type="button" className={button} onClick={()=>void openExternal("https://hub.uni-core.jp/connect/unicrew")
      .catch(()=>setFailed(true))}>{t("signals.manage")}</button>
    {failed&&<p role="alert">{t("signals.failed")}</p>}
    {hooks.map(entry=><SignalRow key={entry.id} entry={entry}/>)}
  </details>;
}
