"use client";

// 端末接続の段2：本人の部屋から PC へ届いたものを、PC の前の人に見せる。
// - 組織の制限（遠隔を止めている・操作を止めている）
// - 本人の部屋で登録して、PC の前で許可を待っている端末（自動では許可しない。ここで「許可」か「断る」を選ぶ）
// Rust の門が閉じているとき（配布版・開発用の環境変数が無い）は remote_relay_status が active を返さないので、何も出さない・何も読まない。
import { syncRelayStatus } from "@/lib/office/owner-link";
import { openExternal } from "@/lib/preview-window";
import { useCallback, useEffect, useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { planOf, planView } from "@/lib/remote/plan-view";

export type RelayOwnerView = {
  limits: { remote: boolean; control: boolean };
  enrollments: { key: string; device: string; access: "view" | "control" }[];
  /** つないでいる PC の数と区分（無ければ出さない） */
  plan?: unknown;
};
/** 読み直す間 */
export const RELAY_OWNER_POLL_MS = 5000;

const button="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-3 py-2 text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-surface)] disabled:opacity-50";
const primary=button+" !border-transparent !bg-[var(--color-accent)] !text-white";

async function call<T>(cmd:string,args?:Record<string,unknown>){
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<T>(cmd,args);
}

type Status={available?:boolean;active?:boolean;enabled?:boolean;connected?:boolean;revision?:number;issue?:string};
export function useRelayOwner(){
  const [view,setView]=useState<RelayOwnerView>();
  const [status,setStatus]=useState<Status>();
  const generation=useRef({value:0}).current;
  const reload=useCallback(async()=>{
    const id=++generation.value;
    try{
      const next=await call<Status>("remote_relay_status");
      if(id!==generation.value||!next)return;
      setStatus(next);
      syncRelayStatus(next);
      const v=next.active?await call<RelayOwnerView>("remote_relay_owner_view"):undefined;
      if(id===generation.value)setView(v);
    }catch{
      if(id===generation.value){setView(undefined);setStatus(old=>old?{...old,issue:"offline"}:old)}
    }
  },[generation]);
  useEffect(()=>{
    if(!isTauri())return;
    void reload();
    return ()=>{generation.value++};
  },[generation,reload]);
  const watch=status?.active||status?.available;
  useEffect(()=>{
    if(!watch)return;
    const timer=window.setInterval(()=>void reload(),RELAY_OWNER_POLL_MS);
    return ()=>window.clearInterval(timer);
  },[watch,reload]);
  return {view,status,reload};
}

const issues:Record<string,string>={signin:"devices.relaySignin",connect:"devices.relayConnect",clock:"devices.relayClock",offline:"devices.relayOffline",limit:"devices.relayLimit",
  tls:"devices.relayTls",closed:"devices.relayClosed",storage:"devices.relayStorage"};
export function RelaySettings({status,reload,address}:{status?:Status;reload:()=>Promise<void>;address:string}){
  const {t}=useTranslation();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState("");
  if(!status?.available)return null;
  const change=async(enabled:boolean)=>{
    setBusy(true);setProblem("");
    try{await call("remote_relay_configure",{enabled})}
    catch{setProblem(t("devices.relaySave"))}
    finally{await reload();setBusy(false)}
  };
  const info=status.issue?(issues[status.issue]??"devices.relayClosed"):
    status.connected?"devices.relayReady":"devices.relayPending";
  return <section data-relay-settings="" className="space-y-2 rounded-xl bg-[var(--color-surface)] p-3">
    <label className="flex items-center gap-2 font-semibold">
      <input type="checkbox" checked={status.enabled===true} disabled={busy} onChange={e=>void change(e.target.checked)}/>
      {t("devices.relayEnable")}
    </label>
    <p>{t("devices.relayAbout")}</p>
    {status.enabled&&<p role="status">{t(info)}</p>}
    {problem&&<p role="alert">{problem}</p>}
    <button type="button" className={button} onClick={()=>void openExternal(address).catch(()=>setProblem(t("devices.relayOpenFailed")))}>{t("devices.relayManage")}</button>
  </section>
}

/** つないでいる PC の数と、RUNner 利用中かどうか（設計 10 章の文）。値が無い・形が違えば何も出さない。 */
export function RelayPlanLine({view}:{view:RelayOwnerView|undefined}){
  const {t}=useTranslation();
  const plan=planOf(view?.plan);
  if(!plan)return null;
  const v=planView(plan);
  const [head,...rest]=v.lines;
  return <section data-relay-plan={v.state} className="space-y-1 rounded-xl bg-[var(--color-panel,var(--color-bg))] p-3">
    <p className="font-semibold">{t(head.key,head.args)}</p>
    {rest.map(l=><p key={l.key}>{t(l.key,l.args)}</p>)}
  </section>
}

export function RelayOwner({view,reload}:{view:RelayOwnerView|undefined;reload:()=>Promise<void>}){
  const {t}=useTranslation();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState("");
  if(!view)return null;
  const limited=!view.limits.remote||!view.limits.control;
  if(!limited&&!view.enrollments.length)return null;
  const answer=async(key:string,device:string,access:string,allow:boolean)=>{
    if(allow&&!await askUser(t("devices.enrollConfirm",{device,access:t("devices."+access)}),{ok:t("devices.approve"),cancel:t("devices.cancel")}))return;
    setBusy(true);setProblem("");
    try{
      if(!await call<boolean>("remote_relay_approve",{key,allow}))setProblem(t("devices.enrollGone"));
    }catch{setProblem(t("devices.problem"))}
    await reload();
    setBusy(false);
  };
  return <section data-relay-owner="" className="space-y-2 rounded-xl bg-sky-50 p-3 text-sky-950">
    {limited&&<>
      <h3 className="font-semibold">{t("devices.rules")}</h3>
      <p data-relay-limit={view.limits.remote?"view":"off"}>{t(view.limits.remote?"devices.viewMax":"devices.noShare")}</p>
    </>}
    {view.enrollments.length>0&&<>
      <h3 className="font-semibold">{t("devices.enrollTitle")}</h3>
      <p>{t("devices.enrollHelp")}</p>
      {view.enrollments.map(e=><div key={e.key} data-relay-enroll="" className="space-y-2 rounded-lg bg-white/70 p-2">
        <p className="break-all">{t("devices.enrollNumber")} <bdi className="font-mono">{e.device}</bdi><br/>{t("devices."+e.access)}</p>
        <div className="flex flex-wrap gap-2">
          <button data-relay-decline="" className={button} disabled={busy} onClick={()=>void answer(e.key,e.device,e.access,false)}>{t("devices.deny")}</button>
          <button data-relay-approve="" className={primary} disabled={busy} onClick={()=>void answer(e.key,e.device,e.access,true)}>{t("devices.approve")}</button>
        </div>
      </div>)}
    </>}
    {problem&&<p role="alert">{problem}</p>}
  </section>
}
