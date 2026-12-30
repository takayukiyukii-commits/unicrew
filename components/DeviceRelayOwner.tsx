"use client";

// 共有中の PC で、新しく届いた端末の申し込みを確認する。
import { allowDesk, forgetDesk, ownerStatus, syncRelayStatus } from "@/lib/office/owner-link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Eye, Hand, ShieldQuestion, Smartphone, Unplug, Wifi, WifiOff, X } from "lucide-react";
import { getLocale, useTranslation, t as translate } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { planOf, planView } from "@/lib/remote/plan-view";

export type RelayOwnerView = {
  limits: { remote: boolean; control: boolean };
  devices?: { id: string; access: "view" | "control"; online?: boolean }[];
  enrollments: { key: string; device: string; access: "view" | "control" }[];
  /** つないでいる PC の数と区分（無ければ出さない） */
  plan?: unknown;
};
async function call<T>(cmd:string,args?:Record<string,unknown>){
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<T>(cmd,args);
}

type Status={available?:boolean;active?:boolean;scope?:string;connected?:boolean;revision?:number;issue?:string};
export function useRelayOwner(scope?:string){
  const notified=useRef(new Set<string>());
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
      if(id!==generation.value)return;
      setView(v);
      if(scope){
        const keys=new Set(v?.enrollments.map(e=>e.key));
        const added=[...keys].some(key=>!notified.current.has(key));
        notified.current=keys;
        // 入口の印は会話の見出しにしか無い。設定やターミナルを見ている間も気づけるよう、カードを閉じている間は知らせる
        if(added&&(!ownerStatus().open||!document.hasFocus()||document.hidden)){
          try {await call("notify_work_done",{title:"UNICREW",body:translate("devices.enrollWaiting")})}
          catch {console.warn("スマホの許可待ちを通知できませんでした")}
        }
      }
    }catch{
      if(id===generation.value){setView(undefined);setStatus(old=>old?{...old,issue:"offline"}:old)}
    }
  },[generation,scope]);
  useEffect(()=>{
    if(!isTauri())return;
    let closed=false;
    void reload();
    if(!scope)return ()=>{generation.value++};
    let last=performance.now();
    const check=()=>{
      if(performance.now()-last<1900)return;
      last=performance.now();
      void reload();
    };
    const remove=import("@tauri-apps/api/event").then(({listen})=>listen<string>("remote-relay://pulse",event=>{
      if(!closed&&event.payload===scope)check();
    })).catch(()=>{console.warn("端末の許可待ちを予備の時計で確認します")});
    const timer=window.setInterval(check,5000);
    return ()=>{closed=true;generation.value++;window.clearInterval(timer);void remove.then(fn=>fn?.())};
  },[generation,reload,scope]);
  return {view:scope&&status?.scope!==scope?undefined:view,status,reload};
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

// 表示のためだけの番号。許可・取り消しには必ず元の識別子を使う。
function phoneNumber(id:string){
  if(!/^[A-Za-z0-9_-]{43}$/.test(id))return "";
  const bytes=Uint8Array.from(atob(id.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0));
  const digits=String(new DataView(bytes.buffer).getUint32(0,false)%1_000_000).padStart(6,"0");
  return digits.slice(0,3)+" "+digits.slice(3);
}

/** 許可したスマホ。1台ずつ外せる（中継とつながっている間だけ＝外したことがスマホにも伝わる）。 */
export function ApprovedDevices({view,ready,reload}:{view?:RelayOwnerView;ready:boolean;reload:()=>Promise<void>}){
  const {t}=useTranslation();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState("");
  if(!view?.devices?.length)return null;
  const remove=async(device:string)=>{
    setBusy(true);setProblem("");
    try{forgetDesk(device);await call("remote_relay_revoke",{device})}
    catch{setProblem(t("devices.problem"))}
    await reload();
    setBusy(false);
  };
  return <section data-relay-approved="" className="phone-group" aria-labelledby="approved-title">
    <h3 className="phone-title" id="approved-title"><Smartphone size={17} aria-hidden/>{t("devices.approved")}</h3>
    <div className="phone-box">
      {view.devices.map(d=>{
        const number=phoneNumber(d.id);
        const online=ready&&d.online===true;
        const Signal=online?Wifi:WifiOff;
        const access=t(d.access==="view"?"devices.view":"devices.phoneControl");
        const status=t(online?"devices.phoneOnline":!ready||d.online===undefined?"devices.phoneUnknown":"devices.phoneOffline");
        return <div className="phone-line phone-device" key={d.id} role="group"
          aria-label={[t("devices.enrollNumber"),number,access,status].join(" ")}>
          <span className="phone-tile" data-online={online}><Signal size={18} aria-hidden/></span>
          <div className="phone-identity">
            <bdi>{number||"—"}</bdi>
            <span>{status} · {access}</span>
          </div>
          <button type="button" data-relay-revoke="" className="phone-button" disabled={busy||!ready}
            aria-label={t("devices.phoneRevoke")+" "+number} onClick={()=>void remove(d.id)}>
            <Unplug size={15} aria-hidden/>{t("devices.phoneRevoke")}
          </button>
        </div>;
      })}
    </div>
    {problem&&<p role="alert">{problem}</p>}
  </section>;
}

/** RUNner での共有を許可する前に読む文。どの窓で許可するときも同じ物を出す。control＝操作も許可する */
export function DeskAccess({control}:{control:boolean}){
  const en=getLocale()==="en";
  return <>
    <p>{en?"This device will be able to read every shared conversation on this PC, including new ones, and the work assigned to agents. It will also see the names of your workspaces, your connected AIs and the names you gave their connections, what’s left of your plans, and your usage.":
      "このPCの共有対象の会話すべて（新しく作る会話も含みます）と担当の作業、作業場所の名前、つないでいるAIと接続の名前、契約の残り、使用量を、この端末で見られるようになります。"}</p>
    {control&&<p data-desk-control="">{en?"It will also be able to start conversations, send instructions and files, cancel queued instructions, stop work, answer requests, change the AI and model, and organize conversations.":
      "新しい会話を始める、指示や資料を送る、順番待ちの指示を取り消す、仕事を止める、確認に答える、AIとモデルを替える、会話を整理することも、この端末からできるようになります。"}</p>}
  </>;
}

export function RelayOwner({view,reload,compact=false}:{compact?:boolean;view:RelayOwnerView|undefined;reload:()=>Promise<void>}){
  const {t}=useTranslation();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState("");
  if(!view)return null;
  const limited=!view.limits.remote||!view.limits.control;
  if(!view.enrollments.length&&(!limited||compact))return null;
  const share=ownerStatus().share;
  const answer=async(key:string,allow:boolean)=>{
    const entry=view.enrollments.find(e=>e.key===key);
    setBusy(true);setProblem("");
    try{
      if(!await call<boolean>("remote_relay_approve",{key,allow}))setProblem(t("devices.enrollGone"));
      else if(share?.desk&&allow&&entry)allowDesk(share.id,entry.device,entry.access==="control",view.enrollments.length===1);
    }catch{setProblem(t("devices.problem"))}
    await reload();
    setBusy(false);
  };
  return <section data-relay-owner="" className="phone-requests">
    {!compact&&limited&&<>
      <h3 className="font-semibold">{t("devices.rules")}</h3>
      <p data-relay-limit={view.limits.remote?"view":"off"}>{t(view.limits.remote?"devices.viewMax":"devices.noShare")}</p>
    </>}
    {view.enrollments.length>0&&<>
      <h3 className="phone-title" role="status"><ShieldQuestion size={19} aria-hidden/>{t("devices.enrollTitle")}</h3>
      <p>{share?.desk?(getLocale()==="en"?"Allow only if the number matches the one shown in RUNner.":"RUNnerに出ている番号と同じ場合だけ、許可してください。"):t("devices.enrollHelp")}</p>
      {view.enrollments.map(e=>{
        const number=phoneNumber(e.device);
        const denied=!view.limits.remote||(!view.limits.control&&e.access==="control");
        const ability=t(e.access==="view"?"devices.view":"devices.phoneControl");
        const Icon=e.access==="view"?Eye:Hand;
        return <div key={e.key} data-relay-enroll="" role="group" aria-label={[t("devices.enrollNumber"),number,ability].join(" ")}>
          <div className="phone-line">
            <bdi className="phone-number">{number||"—"}</bdi>
            <span className="phone-access"><Icon size={15} aria-hidden/>{ability}</span>
          </div>
          {(!number||denied)&&<p>{t(!number?"devices.enrollInvalid":view.limits.remote?"devices.viewMax":"devices.noShare")}</p>}
          {share?.desk&&number&&!denied&&<DeskAccess control={e.access==="control"}/>}
          <div className="phone-actions">
            <button data-relay-approve="" className="phone-button phone-primary" disabled={busy||!number||denied}
              onClick={()=>void answer(e.key,true)}><Check size={17} aria-hidden/>{t("devices.phoneAllow")}</button>
            <button data-relay-decline="" className="phone-button" disabled={busy}
              onClick={()=>void answer(e.key,false)}><X size={16} aria-hidden/>{t("devices.deny")}</button>
          </div>
        </div>;
      })}
    </>}
    {problem&&<p role="alert">{problem}</p>}
  </section>
}
