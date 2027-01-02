"use client";

// 共有中の PC で、新しく届いた端末の申し込みを確認する。
import { allowDesk, checkDeskAuto, deskAutoOffs, forgetDesk, joinDesk, offersDeskAuto, ownerStatus, setDeskAuto, syncRelayStatus } from "@/lib/office/owner-link";
import { joinedDevices } from "@/lib/office/desk-auto";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Eye, Hand, MonitorSmartphone, ShieldQuestion, Smartphone, Unplug, Wifi, WifiOff, X } from "lucide-react";
import { getLocale, useTranslation, t as translate } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { planOf, planView } from "@/lib/remote/plan-view";
import type { DeskAsk } from "@/lib/remote/desk/bridge";

export type RelayOwnerView = {
  /** 端末を外した回数（まだ許可していない端末を外したときも増える） */
  gen?: number;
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
      let v=next.active?await call<RelayOwnerView>("remote_relay_owner_view"):undefined;
      if(id!==generation.value)return;
      // 本人が選んでいれば、2台目からの自分の端末は、ここで聞かずにつなぐ。つないだら、読み直した一覧を出す。
      // つないでいる間に端末が外されていれば、次の一覧を待たずに、聞く側へ戻す
      const joined=!!scope&&!!v&&await joinDesk(scope,v);
      if(joined)v=await call<RelayOwnerView>("remote_relay_owner_view");
      if(id!==generation.value)return;
      if(joined&&v)checkDeskAuto(v.gen);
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
  const {share,profile}=ownerStatus(),en=getLocale()==="en",joined=share?.desk?joinedDevices(profile?.host):{};
  const remove=async(device:string)=>{
    setBusy(true);setProblem("");
    try{forgetDesk(device);await call("remote_relay_revoke",{device})}
    catch{setProblem(t("devices.problem"))}
    await reload();
    setBusy(false);
  };
  return <section data-relay-approved="" className="phone-group" aria-labelledby="approved-title">
    <h3 className="phone-title" id="approved-title"><Smartphone size={17} aria-hidden/>{share?.desk?en?"Connected devices":"つないだ端末":t("devices.approved")}</h3>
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
            {joined[d.id]&&<span data-desk-joined="">{en?"Connected without asking: ":"聞かずにつないだ日時："}{new Date(joined[d.id]).toLocaleString(getLocale(),{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"})}</span>}
          </div>
          <button type="button" data-relay-revoke="" className="phone-button" disabled={busy||!ready}
            aria-label={t("devices.phoneRevoke")+" "+number} onClick={()=>void remove(d.id)}>
            <Unplug size={15} aria-hidden/>{t("devices.phoneRevoke")}
          </button>
        </div>;
      })}
    </div>
    {/* 端末の種類は PC に届いていない。開く・閉じると変わる印で、本人が見分けられるようにする（一覧は数秒おきに読む） */}
    {share?.desk&&view.devices.length>1&&<p className="phone-note" data-desk-which="">{en?
      "Not sure which number is which device? Open or close RUNner on a device and wait a few seconds. The row that changes to “"+t("devices.phoneOnline")+"” when you open it, or “"+t("devices.phoneOffline")+"” when you close it, is that device.":
      "どの番号がどの端末か分からないときは、その端末で RUNner を開くか閉じるかして、数秒待ってください。開くと「"+t("devices.phoneOnline")+"」、閉じると「"+t("devices.phoneOffline")+"」に変わる行が、その端末です。"}</p>}
    {problem&&<p role="alert">{problem}</p>}
  </section>;
}

/** RUNner での共有を許可する前に読む文。どの窓で許可するときも同じ物を出す。control＝操作も許可する */
export function DeskAccess({control}:{control:boolean}){
  const en=getLocale()==="en";
  return <>
    <p>{en?"This device will be able to read every shared conversation on this PC, including past ones from earlier versions and new ones, and the work assigned to agents. It will also see the names of your workspaces, your connected AIs and the names you gave their connections, what’s left of your plans, and your usage.":
      "このPCの共有対象の会話すべて（前の版で作った過去の会話と、これから作る会話も含みます）と担当の作業、作業場所の名前、つないでいるAIと接続の名前、契約の残り、使用量を、この端末で見られるようになります。"}</p>
    {control&&<p data-desk-control="">{en?"It will also be able to start conversations, send instructions and files, cancel queued instructions, stop work, answer requests, change the AI and model, and organize conversations.":
      "新しい会話を始める、指示や資料を送る、順番待ちの指示を取り消す、仕事を止める、確認に答える、AIとモデルを替える、会話を整理することも、この端末からできるようになります。"}</p>}
  </>;
}

/** 2台目からの自分の端末を、この PC で聞かずにつなぐか。許可するときと、つないだあとの一覧で、同じ文を出す。 */
export function DeskAuto({checked,onChange,disabled}:{checked:boolean;onChange:(on:boolean)=>void;disabled?:boolean}){
  const en=getLocale()==="en";
  return <label className="phone-option"><MonitorSmartphone size={17} aria-hidden/>
    <span className="grid gap-0.5">{en?"Connect my other devices without asking here":"自分のほかの端末は、次から聞かずにつなぐ"}
      <span className="phone-note">{en?"Only devices signed in to your UNIHUB account and confirmed with a passkey. This PC tells you when one connects. Removing a device turns this off.":
        "同じUNIHUBアカウントでログインし、パスキーで本人と確かめた端末だけです。つないだときは、このPCに知らせます。端末を外すと、オフに戻ります。"}</span></span>
    <input data-desk-auto="" type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/></label>;
}

/** 許可の画面の印。申し込みごとに持つ。選ぶまでは前の選択で出し、後からほかの所で本人が切ったら、ここで入れた印も外す */
function useAutoMark(){
  const [mark,setMark]=useState<{on:boolean;offs:number}>();
  const offs=deskAutoOffs();
  return [mark?.offs===offs?mark.on:offersDeskAuto(),(on:boolean)=>setMark({on,offs})] as const;
}

/** 前に登録した端末に、RUNner の会話を見せるかを聞く。ask ごとに作り直す */
export function DeskRequest({ask,gen}:{ask:DeskAsk;gen?:number}){
  const en=getLocale()==="en";
  const [auto,setAuto]=useAutoMark();
  return <section className="phone-requests" role="group" data-desk-request="">
    <h3 className="font-semibold">{en?"Allow this device in RUNner?":"この端末のRUNnerを許可しますか？"}　{ask.code}</h3>
    <p>{en?"Only allow your own device showing this number.":"自分のスマホかブラウザに同じ番号が出ている場合だけ許可してください。"}</p>
    <DeskAccess control={ask.control}/>
    <DeskAuto checked={auto} onChange={setAuto}/>
    <div className="phone-actions">
      <button type="button" className="phone-button" onClick={()=>ask.answer(false)}>{en?"Decline":"断る"}</button>
      <button type="button" className="phone-button phone-primary"
        onClick={()=>{if(ask.answer(true))setDeskAuto(auto,gen)}}>{en?"Allow":"許可する"}</button>
    </div>
  </section>;
}

type Entry=RelayOwnerView["enrollments"][number];
type Answer=(entry:Entry,allow:boolean,auto?:boolean)=>Promise<void>;
/** 許可を待っている端末を1台ずつ出す。印も1台ずつ持つので、断った後や申し込みが消えた後に、次の端末へ残らない */
function WaitingDevice({entry,limits,desk,busy,answer}:{entry:Entry;limits:RelayOwnerView["limits"];desk:boolean;busy:boolean;answer:Answer}){
  const {t}=useTranslation();
  const [auto,setAuto]=useAutoMark();
  const number=phoneNumber(entry.device);
  const denied=!limits.remote||(!limits.control&&entry.access==="control");
  const ability=t(entry.access==="view"?"devices.view":"devices.phoneControl");
  const Icon=entry.access==="view"?Eye:Hand;
  return <div data-relay-enroll="" role="group" aria-label={[t("devices.enrollNumber"),number,ability].join(" ")}>
    <div className="phone-line">
      <bdi className="phone-number">{number||"—"}</bdi>
      <span className="phone-access"><Icon size={15} aria-hidden/>{ability}</span>
    </div>
    {(!number||denied)&&<p>{t(!number?"devices.enrollInvalid":limits.remote?"devices.viewMax":"devices.noShare")}</p>}
    {desk&&number&&!denied&&<><DeskAccess control={entry.access==="control"}/><DeskAuto checked={auto} disabled={busy} onChange={setAuto}/></>}
    <div className="phone-actions">
      <button data-relay-approve="" className="phone-button phone-primary" disabled={busy||!number||denied}
        onClick={()=>void answer(entry,true,auto)}><Check size={17} aria-hidden/>{t("devices.phoneAllow")}</button>
      <button data-relay-decline="" className="phone-button" disabled={busy}
        onClick={()=>void answer(entry,false)}><X size={16} aria-hidden/>{t("devices.deny")}</button>
    </div>
  </div>;
}

export function RelayOwner({view,reload,compact=false}:{compact?:boolean;view:RelayOwnerView|undefined;reload:()=>Promise<void>}){
  const {t}=useTranslation();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState("");
  if(!view)return null;
  const limited=!view.limits.remote||!view.limits.control;
  if(!view.enrollments.length&&(!limited||compact))return null;
  const share=ownerStatus().share;
  /** auto＝許可と一緒に選んだ「聞かずにつなぐ」 */
  const answer:Answer=async(entry,allow,auto=false)=>{
    setBusy(true);setProblem("");
    try{
      if(!await call<boolean>("remote_relay_approve",{key:entry.key,allow}))setProblem(t("devices.enrollGone"));
      else if(share?.desk&&allow){
        setDeskAuto(auto,view.gen);
        allowDesk(share.id,entry.device,entry.access==="control",view.enrollments.length===1);
      }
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
      {view.enrollments.map(e=><WaitingDevice key={e.key} entry={e} limits={view.limits} desk={!!share?.desk} busy={busy} answer={answer}/>)}
    </>}
    {problem&&<p role="alert">{problem}</p>}
  </section>
}
