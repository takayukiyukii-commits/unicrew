"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Cable, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { autoLevelOf } from "@/lib/office/engine";
import { ownerContext, ownerStatus, onOwnerChange } from "@/lib/office/owner-link";
import {
  answerOutside, confirmOutside, endOutside, hideOutside, openOutsideConnection,
  outsideSnapshot, showOutside, watchOutside,
} from "@/lib/office/outside-connect";
import { SteadyButton } from "./office/Steady";

const button="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50";
const primary="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 font-semibold text-white hover:bg-slate-700 disabled:opacity-50";
const content="my-2 whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 font-mono text-xs leading-5 text-slate-950 [overflow-wrap:anywhere]";

function Pair({busy}:{busy:boolean}) {
  const {t}=useTranslation();
  const [code,setCode]=useState("");
  return <form className="space-y-2" onSubmit={e=>{e.preventDefault();void confirmOutside(code);setCode("")}}>
    <p>{t("outside.pair")}</p>
    <div className="flex flex-wrap gap-2">
      <input aria-label={t("outside.code")} data-outside-code="" value={code} inputMode="numeric" autoComplete="off" spellCheck={false}
        onChange={e=>setCode(e.target.value.replace(/[^0-9]/g,"").slice(0,6))}
        className="min-w-0 max-w-36 rounded-lg border border-slate-300 px-3 py-1.5 text-base tracking-[.3em]" placeholder="000000" />
      <button data-outside-confirm="" className={primary} type="submit" disabled={busy||code.length!==6}>{t("outside.verify")}</button>
    </div>
  </form>;
}
type Pending=NonNullable<ReturnType<typeof outsideSnapshot>["pending"]>;
function Review({item,busy}:{item:Pending;busy:boolean}) {
  const {t}=useTranslation();
  const {request,preview}=item;
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const id=window.setInterval(()=>setNow(Date.now()),500);return ()=>window.clearInterval(id)},[]);
  const remaining=Math.max(0,Math.ceil((request.expires_at-now)/1000));
  const label=({thread_send:"allowSend",thread_launch:"allowLaunch",thread_interrupt:"allowStop"} as Record<string,string>)[preview.action]??"allowRead";
  return <section data-outside-request={preview.action} className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4">
    <div>
      <h3 className="text-sm font-semibold">{t("outside.waiting")}</h3>
      <p className="text-xs text-amber-900">{t("outside.time",{n:remaining})}</p>
    </div>
    <p>{t("outside."+preview.action)}</p>
    {preview.body&&<div>{t("outside.in")}<pre data-outside-input="" className={content} dir="auto">{preview.body}</pre></div>}
    <div>{t("outside.out")}<pre data-outside-output="" className={content} dir="auto">{preview.output}</pre></div>
    <div className="flex flex-wrap gap-2">
      <button data-outside-deny="" className={button} disabled={busy} onClick={()=>void answerOutside(false)}>{t("outside.deny")}</button>
      <SteadyButton data-outside-allow="" className={primary} disabled={busy||remaining===0} onPress={()=>void answerOutside(true)}>{t("outside."+label)}</SteadyButton>
    </div>
  </section>;
}
export function OutsidePanel() {
  const {t}=useTranslation();
  const panel=useRef<HTMLDialogElement>(null);
  const {open,attached,pending,working,control,paired,waiting,note}=useSyncExternalStore(watchOutside,outsideSnapshot,outsideSnapshot);
  const owner=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const office=ownerContext()?.office;
  useEffect(()=>{
    const el=panel.current;
    if(open&&!el?.open)el?.showModal();
    if(!open&&el?.open)el.close();
  },[open]);
  useEffect(()=>()=>{if(outsideSnapshot().attached)endOutside()},[]);
  return <>
    {!open&&attached&&<button data-outside-active="" className={button+" fixed bottom-3 left-3 z-[48] max-w-[88vw] shadow-md "+(pending?"ring-2 ring-amber-500":"")}
      onClick={showOutside}><Cable size={16}/>{t(pending?"outside.waiting":paired?"outside.live":"outside.title")}</button>}
    <dialog ref={panel} aria-modal="true" data-outside-dialog="" aria-labelledby="outside-title"
      onCancel={e=>{e.preventDefault();hideOutside()}} onClose={()=>{if(outsideSnapshot().open&&!panel.current?.open)hideOutside()}}
      className="m-auto max-h-[92dvh] w-[min(540px,94vw)] overflow-auto rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl backdrop:bg-black/45">
      {open&&<>
        <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
          <Cable size={18}/><h2 id="outside-title" className="flex-1 text-[15px] font-semibold">{t("outside.title")}</h2>
          <button className={button} data-outside-close="" aria-label={t("common.close")} onClick={hideOutside}><X size={16}/></button>
        </header>
        <div className="space-y-4 p-5 text-[13px] leading-5 [overflow-wrap:anywhere]">
          {office&&<p className="rounded-xl bg-slate-50 px-3 py-2 font-medium" dir="auto">{office.name}<span className="block text-xs font-normal text-slate-600">{office.workspace}</span></p>}
          {note&&<p role="status" className="rounded-xl bg-slate-100 p-3" data-outside-note={note}>{t("outside."+note)}</p>}
          {!attached?<><p>{t("outside.lead")}</p>
            {owner.profile?.limits?.outside===false?<p data-outside-blocked="">{t("devices.noOutside")}</p>:
              !owner.source||owner.share||!office?<p>{t("outside.choose")}</p>:<>
              <div className="flex flex-wrap gap-2">
                <button disabled={working} className={primary} data-outside-read="" onClick={()=>void openOutsideConnection(false)}>{t("outside.read")}</button>
                <button disabled={working||autoLevelOf(office)!=="ask"} className={button} data-outside-control="" onClick={()=>void openOutsideConnection(true)}>{t("outside.control")}</button>
              </div>
              <p>{t("outside.controlTip")}</p>
            </>}
          </>:<>
            {paired?<div role="status" data-outside-live="" className="flex flex-wrap items-center gap-2 font-semibold text-emerald-800">
              {t("outside.live")} · {t(control?"outside.control":"outside.read")}
            </div>:<>
              <p>{t("outside.toConnect")}</p>
              <textarea data-outside-manifest="" aria-label={t("outside.toConnect")} className={content+" w-full resize-y border border-slate-200"}
                rows={6} readOnly onFocus={e=>e.target.select()} value={JSON.stringify(attached.manifest,null,2)}/>
              <Pair busy={!!working}/>
            </>}
            {waiting&&<p role="status">{t("outside.wait")}</p>}
            {pending&&<Review key={pending.request.request_id} item={pending} busy={!!working}/>}
            <p className="text-slate-600">{t("outside.life")}</p>
            <button className={button} data-outside-stop="" onClick={()=>endOutside()}>{t("outside.stop")}</button>
          </>}
        </div>
      </>}
    </dialog>
  </>;
}
