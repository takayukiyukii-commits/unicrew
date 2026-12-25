"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Download, MonitorSmartphone, X } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { autoLevelOf } from "@/lib/office/engine";
import { DeviceJobs, DeviceJobStatus, useJobListener } from "./DeviceJobs";
import { TopicEntry, TopicNotice, useTopicListener } from "./DeviceTopic";
import { PageSource, PageReceiver, usePageListener } from "./DevicePreview";
import { TailSharing } from "./TailSharing";
import { GuestBoard, GuestInvite, useGuestListener } from "./GuestBoard";
import { DeviceSignals, useSignals } from "./DeviceSignals";
import { MoveEntry, MoveNotice, useTransferListener } from "./DeviceWork";
import { RelayOwner, RelayPlanLine, RelaySettings, useRelayOwner } from "./DeviceRelayOwner";
import { useTranslation } from "@/lib/i18n";
import {
  confirmAccount, disconnect, enterAccount, hideDevices, installProgram,
  invitePeer, maintainOwner, onOwnerChange, openInvite, ownerContext,
  ownerStatus, refreshPeers, removeAll, removePeer, reviewGrant, showDevices, signInOwner, startSharing,
} from "@/lib/office/owner-link";
import { fileCandidates, ownerTarget, RemoteView } from "@/lib/office/owner-view";

const button="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-3 py-2 text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-surface)] disabled:opacity-50";
const primary=button+" !border-transparent !bg-[var(--color-accent)] !text-white";
const muted="text-xs leading-5 text-[var(--color-muted)]";
const input="w-full min-h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-2.5 py-2 text-sm focus:outline-[var(--color-accent)]";
const code="rounded-xl bg-[var(--color-surface)] p-3 text-center font-mono text-2xl tracking-widest";
const address="https://hub.uni-core.jp/connect/unicrew";

export function useDevicesOpen() {
  return useSyncExternalStore(onOwnerChange,()=>ownerStatus().open,()=>false);
}
function Pairing(){
  const {t}=useTranslation();
  const {profile,number,busy,info}=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const [label,setLabel]=useState("");
  if(!profile)return <form className="space-y-3" onSubmit={e=>{e.preventDefault();if(label.trim())void signInOwner(label.trim())}}>
    <p className={muted}>{t("devices.description")}</p><p className={muted}>{t("devices.login")}</p>
    <label className="block space-y-1.5"><span>{t("devices.label")}</span>
      <input data-device-name="" className={input} maxLength={40} autoComplete="off" value={label}
        aria-describedby={info?.available&&!label.trim()?"device-name-needed":undefined}
        placeholder={t("devices.placeholder")} onChange={e=>setLabel(e.target.value)}/>
    </label>
    {info?.available&&!label.trim()?<p id="device-name-needed" data-device-name-needed="" className={muted}>{t("devices.labelNeeded")}</p>:null}
    <div className="flex flex-wrap gap-2"><button type="submit" className={primary} disabled={!info?.available||!!busy||!label.trim()}
      aria-describedby={info?.available&&!label.trim()?"device-name-needed":undefined}>{t("devices.signIn")}</button>
      <button type="button" className={button} onClick={hideDevices}>{t("devices.local")}</button></div>
  </form>;
  const waiting=profile.phase==="new";
  return <div className="space-y-3">
    <p>{t(waiting?"devices.number":"devices.match")}</p>
    <p data-pair-code="" className={code}>{waiting?number:profile.code}</p>
    <div className="flex flex-wrap gap-2">
      {waiting?<button className={button} disabled={!!busy} onClick={()=>void enterAccount()}>{t("devices.reopen")}</button>
        :<button data-device-confirm="" className={primary} disabled={!!busy} onClick={()=>void confirmAccount()}>{t("devices.confirm")}</button>}
      <button className={button} onClick={()=>void disconnect(true)}>{t("devices.cancel")}</button>
    </div>
  </div>;
}
function ShareOptions(){
  const {t}=useTranslation();
  const {info,busy,source,profile}=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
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
      const snap=await new RemoteView().snapshot(context,{id:"preview",target,terminal,file});
      if(snap.ok)setReview([snap.title,...snap.lines.map(line=>line.name+"  "+line.text),...snap.tools,snap.question?.text,snap.terminal,snap.diff].filter(Boolean).join("\n\n"));
    }catch(e){console.warn("見せる変更を確認できませんでした",e instanceof Error?e.name:"file");setProblem(t("devices.noDiff"))}
    finally{setReading(false)}
  }
  const selected=ownerContext()?.office;
  if(profile?.limits?.remote==="off")return null;
  if(profile?.limits?.askOnly&&selected&&autoLevelOf(selected)!=="ask")return <p role="alert">{t("devices.requireAsk")}</p>;
  if(!target)return <p className={muted}>{t("devices.inactive")}</p>;
  if(!info)return null;
  const scope=t(tail?"devices.tailScope":"devices.scope");
  return <div className="space-y-3">
    <p className="break-words"><span className={muted}>{t("devices.location")}</span><br/><strong>{source.title}</strong></p>
    {profile?.limits?.outside&&<TailSharing busy={!!busy} name={tail} change={setTail}/>}
    {tail!==undefined&&(!tail||!profile?.limits?.outside)?null:!tail&&!info.supported?<p role="status">{t("devices.platform")}</p>:!tail&&!info.installed?<><p className={muted}>{t("devices.installText")}</p>
      <button className={button} data-device-install="" disabled={!!busy} onClick={async()=>{
        if(await askUser(t("devices.getConfirm")))await installProgram()
      }}><Download size={15}/>{t("devices.get")}</button></>:<>
      <p className={muted}>{scope}</p>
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
      <button data-device-start="" className={primary+" w-full"} disabled={!!busy||reading} onClick={async()=>{
        const detail=[scope,source.title,tail?t("devices.tailPrivacy"):"",tail,notify?t("devices.alert"):"",terminal?t("devices.viewTerminal"):"",file,t("devices.warning")].filter(Boolean).join("\n\n");
        if(await askUser(detail,{ok:t("devices.start"),cancel:t("devices.cancel")}))await startSharing(target,terminal,file||undefined,notify,tail)
      }}>{t("devices.start")}</button>
    </>}
  </div>;
}
function Connected() {
  const {t}=useTranslation();
  const {profile,busy,share,retrying}=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const [copy,setCopy]=useState("");
  if(profile?.phase!=="live")return <div data-owner-preparing="" className="flex items-center justify-between gap-2">
    <p role="status">{t("devices.starting")}</p>
    <button className={button} onClick={()=>void disconnect(false)}>{t("devices.cancel")}</button>
  </div>;
  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <strong className={retrying?"bg-amber-50 text-amber-800":"bg-emerald-50 text-emerald-800"}>{t(retrying?"devices.reconnect":"devices.live")}</strong>
      <button data-device-stop="" className={button+" !bg-red-50 !text-red-700"} onClick={()=>void disconnect(false)}>{t("devices.stop")}</button>
    </div>
    <p className={muted}>{t(retrying?"devices.retrying":"devices.open")}</p>
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-all text-xs select-all">{address}</span>
      <button className={button} onClick={async()=>{
        try {await navigator.clipboard.writeText(address);setCopy(t("devices.copied"))}
        catch{setCopy(t("devices.problem"))}
      }}>{copy||t("devices.copy")}</button>
    </div>
    {share?.tail?<p data-tail-live="" className="break-all">{t("devices.tailLive")} <bdi>{share.tail}</bdi></p>:<GuestInvite/>}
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
export function DevicesPanel(){
  const {t}=useTranslation();
  const suggested=useTransferListener();
  const state=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const {open,profile,share,busy,source,info,error,notice,retrying}=state;
  const connected=profile?.phase==="live"||profile?.phase==="paired";
  const expires=profile?.expires&&Date.parse(profile.expires);
  const panel=useRef<HTMLDialogElement>(null);
  useEffect(maintainOwner,[]);
  useJobListener();
  useTopicListener();
  usePageListener();
  useGuestListener();
  const signalWarning=useSignals(profile,open);
  const relayOwner=useRelayOwner();
  const waiting=!!relayOwner.view?.enrollments.length;
  useEffect(()=>{
    if(open&&!panel.current?.open)panel.current?.showModal();
    if(!open&&panel.current?.open)panel.current.close();
  },[open]);
  return <>
    {/* 右下に置くと、幅 1400 以下で入力欄の「送る」などに重なる。押せる部品の無い、見出しの下の中央に置く */}
    {!open&&(share||signalWarning||notice||waiting||(!profile&&error))&&<button data-owner-active="" className={button+" fixed left-1/2 top-14 z-[48] max-w-xs -translate-x-1/2 shadow-md"}
      onClick={()=>void showDevices()}><MonitorSmartphone size={16}/>{waiting?t("devices.enrollWaiting"):share?t(retrying?"devices.reconnect":profile?.phase==="live"?"devices.live":"devices.starting"):notice||t(signalWarning?"signals.warning":"devices.ended")}</button>}
    <dialog ref={panel} aria-modal="true" aria-labelledby="device-title" data-device-panel=""
      onCancel={e=>{e.preventDefault();hideDevices()}} onClose={()=>{if(ownerStatus().open&&!panel.current?.open)hideDevices()}}
      className="m-auto max-h-[92dvh] w-[min(480px,94vw)] overflow-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] shadow-2xl backdrop:bg-black/45">
      {open&&<>
        <header className="sticky top-0 flex items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-5 py-3">
          <MonitorSmartphone size={18}/><h2 id="device-title" className="flex-1 text-[15px] font-semibold">{t("devices.title")}</h2>
          <button className={button} data-owner-close="" aria-label={t("common.close")} onClick={hideDevices}><X size={16}/></button>
        </header>
        <div className="space-y-4 p-5 text-[13px] leading-5">
          {busy&&<p role="status">{t("devices.working")}</p>}
          {notice&&<p data-owner-notice="" role="status" className="rounded-lg bg-amber-50 p-3 text-amber-950">{notice}</p>}
          {error&&<p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-950">{error}</p>}
          <MoveNotice/>
          <TopicNotice/>
          <DeviceJobStatus/>
          {profile?.limits&&(profile.limits.remote!=="control"||profile.limits.askOnly||!profile.limits.outside)&&
            <section data-device-limits="" className="space-y-1 rounded-xl bg-sky-50 p-3 text-sky-950">
              <h3 className="font-semibold">{t("devices.rules")}</h3>
              {profile.limits.remote!=="control"&&<p>{t(profile.limits.remote==="off"?"devices.noShare":"devices.viewMax")}</p>}
              {profile.limits.askOnly&&<p>{t("devices.askMax")}</p>}
              {!profile.limits.outside&&<p>{t("devices.noOutside")}</p>}
            </section>}
          <RelaySettings status={relayOwner.status} reload={relayOwner.reload} address={address}/>
          <RelayPlanLine view={relayOwner.view}/>
          <RelayOwner view={relayOwner.view} reload={relayOwner.reload}/>
          {info&&!info.available?<p>{t("devices.disabled")}</p>:connected?<><div className="flex items-center justify-between gap-2">
            <span data-owner-expiry="" className={muted}>{typeof expires==="number"&&Number.isFinite(expires)
              ?t("devices.until",{time:new Date(expires).toLocaleString()}):t("devices.signed")}</span>
            <button className={button} data-device-logout="" onClick={async()=>{
              if(await askUser(t("devices.signoutConfirm")))await disconnect(true)
            }}>{t("devices.signout")}</button>
          </div>
            {share?<Connected/>:profile?.closing?<p role="status">{t("devices.closing")}</p>:<ShareOptions key={"share-"+source?.target}/>}
            {(!profile?.limits||profile.limits.remote==="control")&&<LinkedComputers suggested={!!suggested}/>}
            {profile?.limits?.remote==="control"&&<DeviceJobs key={"jobs-"+source?.target}/>}
            {!share&&<DeviceSignals/>}
            <button className={button+" w-full !bg-red-50 !text-red-700"} data-device-revoke-all="" onClick={()=>void removeAll()}>{t("devices.all")}</button>
          </>:<Pairing/>}
        </div>
      </>}
    </dialog>
  </>
}
