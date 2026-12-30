"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Bell, CheckCheck, Download, ExternalLink, Eye, Info, ListChecks, MessageSquare, MonitorSmartphone, Send, ShieldOff, SlidersHorizontal, Smartphone, X } from "lucide-react";
import { createPortal } from "react-dom";
import { ChatButton } from "./office/ChatHint";
import { askUser } from "@/lib/ask-user";
import { autoLevelOf } from "@/lib/office/engine";
import { DeviceJobs, DeviceJobStatus, useJobListener } from "./DeviceJobs";
import { TopicEntry, TopicNotice, useTopicListener } from "./DeviceTopic";
import { PageSource, PageReceiver, usePageListener } from "./DevicePreview";
import { TailSharing } from "./TailSharing";
import { GuestBoard, GuestInvite, useGuestListener } from "./GuestBoard";
import { DeviceSignals, useSignals } from "./DeviceSignals";
import { MoveEntry, MoveNotice, useTransferListener } from "./DeviceWork";
import { PhoneShare, phoneStatusKey } from "./PhoneShare";
import { RelayOwner, RelayPlanLine, useRelayOwner } from "./DeviceRelayOwner";
import { getLocale, useTranslation } from "@/lib/i18n";
import {
  checkProgram, confirmAccount, disconnect, reopenAccount, hideDevices, installProgram,
  initialPcLabel, invitePeer, maintainOwner, noVaultKey, onOwnerChange, openInvite, ownerContext,
  ownerStatus, refreshPeers, removeAll, removePeer, retryDesk, reviewGrant, shareDesk, showDevices, signInOwner, startSharing, stopSharing,
} from "@/lib/office/owner-link";
import { fileCandidates, ownerTarget, RemoteView } from "@/lib/office/owner-view";
import { shareable } from "@/lib/office/shareable";
import { LINK_TRIAL } from "@/lib/office/link-trial";

const button="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-3 py-2 text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-surface)] disabled:opacity-50";
const primary=button+" !border-transparent !bg-[var(--color-accent)] !text-white";
const muted="text-xs leading-5 text-[var(--color-muted)]";
const input="w-full min-h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-2.5 py-2 text-sm focus:outline-[var(--color-accent)]";
const code="rounded-xl bg-[var(--color-surface)] p-3 text-center font-mono text-2xl tracking-widest";
const address="https://hub.uni-core.jp/connect/unicrew";

export function useDevicesOpen() {
  return useSyncExternalStore(onOwnerChange,()=>ownerStatus().open,()=>false);
}
export function Pairing({required=false}:{required?:boolean}={}){
  const {t}=useTranslation();
  const {profile,number,busy,info}=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const [label,setLabel]=useState(initialPcLabel);
  const helpId=required?"login-name-needed":"device-name-needed";
  const needsName=info?.available&&!label.trim();
  if(!profile)return <form className="space-y-3" onSubmit={e=>{e.preventDefault();if(info?.available&&label.trim())void signInOwner(label.trim(),required)}}>
    {!required&&<><p className={muted}>{t("devices.description")}</p>
      {LINK_TRIAL&&<p data-link-trial="" role="note" className="phone-notice"><Info size={18} className="shrink-0" aria-hidden/>{t("devices.trial")}</p>}
      {!info?.noVault&&<p className={muted}>{t("devices.login")}</p>}</>}
    <label className="block space-y-1.5"><span>{t("devices.label")}</span>
      <input data-device-name="" className={input} maxLength={40} autoComplete="off" value={label}
        aria-describedby={info?.available?helpId:undefined}
        placeholder={t("devices.placeholder")} onChange={e=>setLabel(e.target.value)}/>
    </label>
    {needsName?<p id={helpId} data-device-name-needed="" className={muted}>{t("devices.labelNeeded")}</p>:
      info?.available?<p id={helpId} data-device-name-hint="" className={muted}>{t("devices.labelHint")}</p>:null}
    <div className="flex flex-wrap gap-2"><button type="submit" className={required?button:primary} disabled={!info?.available||!!busy||!label.trim()}
      aria-describedby={needsName?helpId:undefined}>{t("devices.signIn")}{required&&<ExternalLink size={16} aria-hidden/>}</button>
      {!required&&<button type="button" className={button} onClick={hideDevices}>{t("devices.local")}</button>}</div>
    {required&&<p className={muted}>{t("login.notice")}</p>}
  </form>;
  const waiting=profile.phase==="new";
  return <div className="space-y-3">
    <p>{t(waiting?"devices.number":"devices.match")}</p>
    <p data-pair-code="" className={code}>{waiting?number:profile.code}</p>
    <div className="flex flex-wrap gap-2">
      {waiting?<button className={button} disabled={!!busy} onClick={()=>void reopenAccount(required)}>{t("devices.reopen")}</button>
        :<button data-device-confirm="" className={required?button:primary} disabled={!!busy} onClick={()=>void confirmAccount()}>{t("devices.confirm")}</button>}
      <button className={button} onClick={()=>void disconnect(true)}>{t("devices.cancel")}</button>
    </div>
  </div>;
}
function SharingArea({suggested,relayOwner}:{suggested:boolean;relayOwner:ReturnType<typeof useRelayOwner>}){
  const {t}=useTranslation();
  const {info,busy,source,profile,share}=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const [tail,setTail]=useState<string>();
  const [terminal,setTerminal]=useState(false);
  const [notify,setNotify]=useState(false);
  const [files,setFiles]=useState<string[]>();
  const [file,setFile]=useState("");
  const [review,setReview]=useState("");
  const [problem,setProblem]=useState("");
  const [reading,setReading]=useState(false);
  const target=source?.target;
  async function read(preview:boolean) {
    const context=ownerContext();
    if(!context||!target||ownerTarget(context.office)!==target)return;
    setReading(true);setProblem("");
    try {
      if(!preview){
        const list=await fileCandidates(context.office);
        setFiles(list);
        if(!list.length)setProblem(t("devices.none"));
        return;
      }
      const snap=await new RemoteView(shareable).snapshot(context,{id:"preview",target,terminal,file});
      if(snap.ok)setReview([snap.title,...snap.lines.map(line=>line.name+"  "+line.text),...snap.tools,snap.question?.text,snap.terminal,snap.diff].filter(Boolean).join("\n\n"));
    }catch(e){console.warn("見せる変更を確認できませんでした",e instanceof Error?e.name:"file");setProblem(t("devices.noDiff"))}
    finally{setReading(false)}
  }
  const selected=ownerContext()?.office;
  if(!profile||!info)return null;
  const limits=profile.limits;
  const blocked=limits?.remote==="off";
  const needsAsk=limits?.askOnly&&selected&&autoLevelOf(selected)!=="ask";
  const available=!blocked&&!needsAsk&&!profile.closing&&!!target;
  const relayView=share?.relay?relayOwner.view:undefined;
  const privateLink=limits?.outside&&(share?.tail||tail);
  const canLink=!blocked&&(profile.direct===true||!!privateLink);
  const phoneScope=t("devices.phoneScope");
  const start=async(route:"phone"|"direct"|"tail")=>{
    if(!source||!target||!available)return;
    const scope=route==="phone"?[phoneScope,t(limits?.remote==="view"?"devices.phoneView":"devices.phonePermission")].join(" "):t(route==="tail"?"devices.tailScope":"devices.scope");
    const detail=[source.label,scope,route==="tail"?t("devices.tailPrivacy"):"",tail,notify?t("devices.alert"):"",terminal?t("devices.viewTerminal"):"",file,t("devices.warning")].filter(Boolean).join("\n\n");
    if(await askUser(detail,{ok:t("devices.start"),cancel:t("devices.cancel")}))
      await startSharing(target,terminal,file||undefined,notify,route==="tail"?tail:undefined,route==="direct");
  };
  return <>
    {share?.relay?<PhoneShare view={relayView} ready={relayOwner.status?.connected===true} reload={relayOwner.reload}/>:share?<Connected/>:
    <section data-phone-card="" className="phone-box phone-intro">
      {source&&<div className="phone-line">
        <span className="phone-tile"><MessageSquare size={18} aria-hidden/></span>
        <div className="phone-identity"><p>{t("devices.location")}</p><h3 dir="auto">{source.label}</h3></div>
      </div>}
      {blocked?<p data-device-limits="" role="status" className="phone-notice"><ShieldOff size={18} aria-hidden/>{t("devices.rules")} · {t("devices.noShare")}</p>:
       profile.closing?<p role="status">{t("devices.closing")}</p>:
       needsAsk?<p role="alert">{t("devices.requireAsk")}</p>:
       !target?<p className={muted}>{t("devices.inactive")}</p>:<>
        {limits?.remote==="view"&&<p data-device-limits="">{t("devices.viewMax")}</p>}
        {tail===undefined?<ul className="phone-features">
          <li><Eye size={16} aria-hidden/>{t(limits?.remote==="view"?"devices.phoneRead":"devices.phoneFollow")}</li>
          <li><CheckCheck size={16} aria-hidden/>{t(limits?.remote==="view"?"devices.phoneProgress":"devices.phoneReply")}</li>
          <li>{limits?.remote==="view"?<ListChecks size={16} aria-hidden/>:<Send size={16} aria-hidden/>}
            {t(limits?.remote==="view"?"devices.phoneReview":"devices.phoneRequest")}</li>
        </ul>:<p>{phoneScope}</p>}
        <p className="phone-note">{t("devices.phoneEnd")}</p>
        {tail===undefined?<button data-device-start="" className="phone-button w-full" disabled={!!busy||reading}
          onClick={()=>void start("phone")}><Smartphone size={17} aria-hidden/>{t("devices.phoneStart")}</button>:
          privateLink?<button data-device-start="" className={primary+" w-full"} disabled={!!busy||reading}
          onClick={()=>void start("tail")}>{t("devices.tailStart")}</button>:<p className={muted}>{t("devices.tailExplain")}</p>}
      </>}
    </section>}
    <details data-device-advanced="" open={suggested||undefined} className="border-t border-[var(--color-border)] pt-3"
      onToggle={e=>{if(e.currentTarget.open&&profile.direct&&!share)void checkProgram()}}>
      <summary className="cursor-pointer font-semibold"><SlidersHorizontal size={15} className="mx-2 inline-block" aria-hidden/>{t("devices.advanced")}</summary>
      <div className="mt-3 space-y-3">
      {!share&&available&&<>
      <label className="flex items-start gap-2"><input type="checkbox" data-share-alert="" checked={notify}
        disabled={!!busy} onChange={e=>setNotify(e.target.checked)}/>{t("devices.alert")}</label>
      <label className="flex items-start gap-2"><input data-share-terminal="" type="checkbox" checked={terminal}
        disabled={!!busy} onChange={e=>{setTerminal(e.target.checked);setReview("")}}/>{t("devices.viewTerminal")}</label>
      {!files?.length?<button className={button} disabled={!!busy||reading} onClick={()=>void read(false)}>{t("devices.chooseFile")}</button>
        :<label className="block space-y-1.5"><span>{t("devices.diff")}</span>
          <select className={input} value={file} disabled={!!busy} onChange={e=>{setFile(e.target.value);setReview("")}}>
            <option value="">{t("devices.noFile")}</option>{files.map(f=><option key={f} value={f}>{f}</option>)}
          </select></label>}
      <p className={muted}>{t("devices.warning")}</p>
      {problem&&<p role="status">{problem}</p>}
      <button className={button} data-device-preview="" disabled={!!busy||reading} onClick={()=>void read(true)}>{t("devices.preview")}</button>
      {review&&<pre data-device-preview-text="" dir="auto" className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--color-surface)] p-3 text-xs">{review}</pre>}
      {limits?.outside&&<TailSharing busy={!!busy} name={tail} change={setTail}/>}
      {profile.direct===true&&tail===undefined&&info.supported!==undefined&&(
        !info.supported?<p role="status">{t("devices.platform")}</p>:!info.installed?<><p className={muted}>{t("devices.installText")}</p>
          <button className={button} data-device-install="" disabled={!!busy} onClick={async()=>{
            if(await askUser(t("devices.getConfirm")))await installProgram()
          }}><Download size={15}/>{t("devices.get")}</button></>:
          <button className={button} data-device-direct="" disabled={!!busy||reading} onClick={()=>void start("direct")}>{t("devices.directStart")}</button>
      )}
      </>}
      {canLink&&(!limits||limits.remote==="control")&&<>
        <LinkedComputers suggested={suggested}/>
        {limits&&<DeviceJobs key={"jobs-"+target}/>}
        {!share&&limits?.outside&&<DeviceSignals/>}
      </>}
      {limits?.askOnly&&<p className={muted}>{t("devices.askMax")}</p>}
      <RelayPlanLine view={relayView}/>
      <button className={button+" w-full"} data-device-revoke-all="" disabled={!!busy} onClick={()=>void removeAll()}>{t("devices.all")}</button>
      </div>
    </details>
  </>;
}

function Connected() {
  const {t}=useTranslation();
  const {profile,busy,share,retrying}=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const [copy,setCopy]=useState("");
  if(!profile||profile.phase!=="live")return <div data-owner-preparing="" className="flex items-center justify-between gap-2">
    <p role="status">{t("devices.starting")}</p>
    <button className={button} onClick={()=>void disconnect(false)}>{t("devices.cancel")}</button>
  </div>;
  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <strong role="status">{t(retrying?"devices.reconnect":"devices.live")}</strong>
      <button data-device-stop="" className={button} onClick={()=>void disconnect(false)}>{t("devices.stop")}</button>
    </div>
    <p className={muted}>{t(retrying?"devices.retrying":"devices.open")}</p>
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-all text-xs select-all">{address}</span>
      <button className={button} onClick={async()=>{
        try {await navigator.clipboard.writeText(address);setCopy(t("devices.copied"))}
        catch{setCopy(t("devices.problem"))}
      }}>{copy||t("devices.copy")}</button>
    </div>
    {share?.tail?<p data-tail-live="" className="break-all">{t("devices.tailLive")} <bdi>{share.tail}</bdi></p>:profile.direct&&profile.limits?.outside?<GuestInvite/>:null}
    {profile?.grants.map(grant=><div key={grant.id} data-device-access={grant.access} className="space-y-2 rounded-xl border border-[var(--color-border)] p-3">
      {grant.state==="active"?
        <strong data-device-connected="" role="status" className="break-words">{t("devices.attached",{name:grant.name})}</strong>:
        <strong className="break-words">{grant.name}</strong>}
      <div>{t("devices."+grant.access)}</div>
      {grant.state==="pending"?<>
        <p className={muted}>{t(grant.access==="guest"?"guest.compare":"devices.grant")}</p>
        <p className={code}>{grant.code}</p>
        <div className="flex flex-wrap gap-2"><button className={button} disabled={!!busy} onClick={()=>void reviewGrant(grant,false)}>{t("devices.deny")}</button>
          <button data-device-allow="" className={primary} disabled={!!busy||!!retrying} onClick={()=>void reviewGrant(grant,true)}>{t("devices.approve")}</button>
        </div>
      </>:<>
        <button className={button} disabled={!!busy} onClick={()=>void reviewGrant(grant,false)}>{t("devices.revoke")}</button>
        {grant.access==="transfer"&&profile.limits?.outside&&<PageSource key={grant.id} grant={grant}/>}
        {grant.access==="guest"&&<GuestBoard key={grant.id} grant={grant}/>}
      </>}
    </div>)}
  </div>
}

function LinkedComputers({suggested}:{suggested:boolean}){
  const {t}=useTranslation();
  const {pendingPeer,peers,busy}=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  return <details key={Number(suggested)} open={suggested||undefined} className="mt-2 border-t border-[var(--color-border)] pt-3" data-device-peers="">
    <summary className="cursor-pointer font-semibold">{t("devices.peers")}</summary>
    <div className="mt-2 space-y-3">
      <p className={muted}>{t("devices.peersHelp")}</p>
      <button className={button} disabled={!!busy} onClick={()=>void refreshPeers()}>{t("devices.find")}</button>
      {peers?.length===0&&<p>{t("devices.notSharing")}</p>}
      {peers?.map(pc=><div key={pc.id} className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 break-all">{pc.label}</span>
          {pc.link?<><span className={muted}>{t(pc.state==="active"?"devices.linked":pc.state==="detached"?"devices.ended":"devices.pending")}</span>
              <button className={button} disabled={!!busy} onClick={()=>void removePeer(pc)}>{t("devices.revoke")}</button></>
            :<button className={button} disabled={!!busy||!pc.available} onClick={()=>void invitePeer(pc)}>{t(pc.available?"devices.invite":"devices.notSharing")}</button>}
        </div>
        {pendingPeer&&pendingPeer.id===pc.link&&<>
          <p className={code}>{pendingPeer.code}</p>
          <button className={button} onClick={()=>void openInvite()}>{t("devices.pair")}</button>
        </>}
        {ownerStatus().profile?.limits?.outside&&<PageReceiver key={"page-"+[pc.link,ownerStatus().source?.target].join(".")} peer={pc}/>}
        <TopicEntry key={"topic-"+[pc.link,ownerStatus().source?.target].join(".")} peer={pc}/>
        <MoveEntry key={[pc.link,ownerStatus().source?.target].join(".")} peer={pc}/>
      </div>)}
    </div>
  </details>
}
export function DevicesPanel({header}:{header?:HTMLElement|null}={}){
  const {t}=useTranslation();
  const suggested=useTransferListener();
  const state=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const {open,profile,share,busy,source,info,error,notice,retrying}=state;
  const connected=profile?.phase==="live"||profile?.phase==="paired";
  // 本人がオンにした PC は、起動し直したあとも、線が切れたあとも、自分でつなぎ直す
  const resuming=!!state.deskKept&&!share&&profile?.limits?.remote!=="off";
  const resumeLabel=getLocale()==="en"?"Reconnecting to RUNner":"RUNnerにつなぎ直しています";
  const expires=profile?.expires&&Date.parse(profile.expires);
  const panel=useRef<HTMLDialogElement>(null);
  useEffect(maintainOwner,[]);
  useJobListener();
  useTopicListener();
  usePageListener();
  useGuestListener();
  const signalWarning=useSignals(state.keptOffline||!profile?.limits?.outside||(!profile.direct&&!share?.tail)?undefined:profile,open);
  const relayOwner=useRelayOwner(share?.relay?share.id:undefined);
  const pending=(share?.relay?relayOwner.view?.enrollments.length??0:0)+Number(!!state.deskAsk);
  const status=pending?t("devices.phoneWaiting"):share?t(share.relay?phoneStatusKey(state):retrying?"devices.reconnect":
    profile?.phase==="live"?"devices.live":"devices.starting"):notice||(resuming?resumeLabel:signalWarning?t("signals.warning"):!profile?error:undefined);
  const tone=pending?"waiting":!share?resuming&&!notice?"starting":status?"notice":"idle":share.relay?state.relayReady?"ready":"starting":
    !retrying&&profile?.phase==="live"?"ready":"starting";
  useEffect(()=>{
    const dialog=panel.current;
    if(!dialog)return;
    if(!open){if(dialog.open)dialog.close();return}
    if(!dialog.open)dialog.showModal();
    // WebKit の標準 cancel は次の端末の依頼が届いた後に発生し得る。
    // 保存中に入力部品が無効になって body へフォーカスが戻った場合も、押した時点の画面だけを閉じる。
    const doc=dialog.ownerDocument;
    const close=(e:KeyboardEvent)=>{
      if(e.key!=="Escape"||e.defaultPrevented||e.isComposing||e.keyCode===229||!dialog.open)return;
      const target=e.target;
      if(target===doc.body){
        if(doc.querySelectorAll("dialog[open]").length!==1)return;
      }else if(!(target instanceof Element)||target.closest("dialog")!==dialog)return;
      e.preventDefault();e.stopPropagation();
      if(!e.repeat)hideDevices();
    };
    doc.addEventListener("keydown",close);
    return ()=>doc.removeEventListener("keydown",close);
  },[open]);
  useEffect(()=>{
    if(open&&pending&&panel.current)panel.current.scrollTop=0;
  },[open,pending,state.deskAsk]);
  // 試している間は、サインインした PC と、伝えることがあるときだけ見出しに出す。ほかの人は押しても使えない。
  const entry=!LINK_TRIAL||!!profile||!!status;
  return <>
    {header&&entry&&createPortal(<>
      <ChatButton data-owner-active="" data-phone-tone={tone} aria-haspopup="dialog" aria-expanded={open}
        label={[t("devices.phoneEntry"),status].filter(Boolean).join(" · ")} onClick={()=>void showDevices()}>
        <Smartphone size={17} aria-hidden/>
        {pending>0?<span>{status}</span>:status&&<span className="sr-only">{status}</span>}
      </ChatButton>
      <span className="sr-only" role="status">{!open&&status}</span>
    </>,header)}
    <dialog ref={panel} aria-modal="true" aria-labelledby="device-title" data-device-panel=""
      onCancel={e=>{e.preventDefault();hideDevices()}} onClose={()=>{if(ownerStatus().open&&!panel.current?.open)hideDevices()}}
      className="m-auto max-h-[92dvh] w-[min(480px,94vw)] overflow-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] shadow-2xl backdrop:bg-black/45">
      {open&&<>
        <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-5 py-3">
          <MonitorSmartphone size={18}/><h2 id="device-title" className="flex-1 text-[15px] font-semibold">{t("devices.title")}</h2>
          <button className={button} data-owner-close="" aria-label={t("common.close")} onClick={hideDevices}><X size={16}/></button>
        </header>
        <div className="space-y-4 break-words p-4 text-[13px] leading-5">
          {state.deskAsk&&<section className="phone-requests" role="group" data-desk-request="">
            <h3 className="font-semibold">{getLocale()==="en"?"Allow this device in RUNner?":"この端末のRUNnerを許可しますか？"}　{state.deskAsk.code}</h3>
            <p>{getLocale()==="en"?"Only allow your own device showing this number. It will see all shared conversations on this PC, and the names and usage of your connected AIs.":"自分のスマホかブラウザに同じ番号が出ている場合だけ許可してください。このPCの共有対象の会話すべてと、つないでいるAIの名前や使用量を見られるようになります。"}</p>
            {state.deskAsk.control&&<p>{getLocale()==="en"?"It can also send instructions and files, cancel queued instructions, stop work, answer requests, change the AI and model, and organize conversations.":"指示や資料の送信、順番待ちの指示の取り消し、仕事の停止、確認への回答、AIとモデルの変更、会話の整理もできます。"}</p>}
            <div className="phone-actions">
              <button type="button" className="phone-button" onClick={()=>state.deskAsk?.answer(false)}>{getLocale()==="en"?"Decline":"断る"}</button>
              <button type="button" className="phone-button phone-primary" onClick={()=>state.deskAsk?.answer(true)}>{getLocale()==="en"?"Allow":"許可する"}</button>
            </div>
          </section>}
          {resuming&&profile&&<section className="phone-box phone-intro" data-desk-resuming="">
            <h3 className="phone-title" role="status">{resumeLabel}</h3>
            <p>{getLocale()==="en"?"UNICREW keeps trying by itself. You can close this window.":"つながるまで、間を空けて自動で試します。この窓は閉じてかまいません。"}</p>
            <div className="phone-actions">
              <button type="button" className="phone-button" onClick={()=>void stopSharing()}>{getLocale()==="en"?"Stop using RUNner":"RUNnerで使うのをやめる"}</button>
              <button type="button" className="phone-button phone-primary" disabled={!!busy} onClick={()=>void retryDesk()}>{getLocale()==="en"?"Try now":"いますぐ試す"}</button>
            </div>
          </section>}
          {profile?.phase==="paired"&&info?.available&&!state.keptOffline&&!profile.closing&&!share&&!state.deskKept&&profile.limits?.remote!=="off"&&
            <section className="phone-box phone-intro" data-desk-offer="">
              <h3 className="phone-title">{getLocale()==="en"?"RUNner · Early access":"RUNner 先行利用"}</h3>
              <p>{getLocale()==="en"?"Approved devices can see all supported conversations on this PC, including new ones, the work assigned to agents, and the usage of your connected AIs. This PC remembers device permissions and reconnects by itself after UNICREW restarts. By default, it won't go to sleep by itself while connected and for up to 30 minutes after losing the connection. You can change that here while sharing.":"このPCの共有対象の会話すべてと担当の作業、つないでいるAIの使用量を、許可した端末に表示します。新しく作る会話も含みます。端末の許可はこのPCに保存します。UNICREWを起動し直したあとも、自動でつながります。初期設定では、つながっている間と、途切れてから30分までは、PCを自動ではスリープさせません。共有中に、この窓で切り替えられます。"}</p>
              <button type="button" className="phone-button phone-primary" disabled={!!busy} onClick={()=>void shareDesk()}>
                <Smartphone size={16}/>{getLocale()==="en"?"Use these conversations in RUNner":"RUNnerでも同じ会話を使う"}</button>
            </section>}
          {share?.desk&&<p role="status">{getLocale()==="en"?"On your phone, open UNIHUB in Safari or Chrome and choose RUNner. Sharing stays on when you switch conversations on this PC.":"スマホの Safari か Chrome で UNIHUB を開き、RUNner を選んでください。PCで別の会話に移っても共有は続きます。"}</p>}
          {connected&&share?.relay&&<RelayOwner compact view={relayOwner.view} reload={relayOwner.reload}/>}
          {busy&&!share&&busy!=="programInfo"&&<p role="status">{t("devices.working")}</p>}
          {notice&&<p data-owner-notice="" role="status" className="phone-notice"><Bell size={17} aria-hidden/>{notice}</p>}
          {error&&<p role="alert" className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3">{error}</p>}
          {state.removed&&!error&&!notice&&<p role="status">{t("devices.signedOut")}</p>}
          {error!==t("devices.vaultFailed")&&(info?.noVault||profile?.noVault)&&<p role="status">{t(noVaultKey())}</p>}
          {state.keptOffline&&!share&&<p role="status" className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3">{t("devices.keptOffline")}</p>}
          <MoveNotice/>
          <TopicNotice/>
          <DeviceJobStatus/>
          {info&&!info.available?<p>{t("devices.disabled")}</p>:connected?<>
            {/* 共有している間は、通信の具合にかかわらず、止めるボタンを出しておく */}
            {(share||!state.keptOffline)&&<SharingArea key={share?.id??"idle-"+source?.target} suggested={!!suggested||!!state.pendingPeer} relayOwner={relayOwner}/>}
            <div className="phone-account">
              <span data-owner-expiry="" className="min-w-0 flex-1 text-balance text-xs leading-5">{profile.kept?t("devices.kept"):typeof expires==="number"&&Number.isFinite(expires)
                ?t("devices.until",{time:new Date(expires).toLocaleString()}):t("devices.signed")}</span>
              <button className={button+" shrink-0"} data-device-logout="" onClick={async()=>{
                if(await askUser(t("devices.signoutConfirm")))await disconnect(true)
              }}>{t("devices.signout")}</button>
            </div>
          </>:<Pairing/>}
        </div>
      </>}
    </dialog>
  </>
}
