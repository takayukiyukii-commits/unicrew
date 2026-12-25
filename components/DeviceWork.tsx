"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRightLeft, Check, Send, X } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { activePeer, composeMove, readChanges, visibleLayers, type ReviewedMove } from "@/lib/office/device-move";
import {
  acceptMove, afterReply, checkDelivery, clearMoveNotice, deliver, maintainTransfers, refuseMove, releaseUnknown,
  stopReminder, transferState, watchTransfer,
} from "@/lib/office/device-transfer";
import { onOwnerChange, ownerContext, ownerStatus, type LinkedPC } from "@/lib/office/owner-link";
import { ownerAccess, ownerTarget } from "@/lib/office/owner-view";
import { agentName } from "@/lib/office/agents";
import { leadOf } from "@/lib/office/engine";
import type { Office, OfficeRun } from "@/lib/office/types";

const action="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-3 py-2 text-xs font-medium hover:bg-[var(--color-surface)] disabled:opacity-50";
const primary=action+" !border-transparent !bg-[var(--color-accent)] !text-white";
const muted="text-xs leading-5 text-[var(--color-muted)]";
const pre="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-xs leading-5 select-text";
const check="flex items-start gap-2 text-xs leading-5";
const useMoves=()=>useSyncExternalStore(watchTransfer,transferState,transferState);

function Contents({review}:{review:ReviewedMove}) {
  const {t}=useTranslation();
  const {transfer,chat,omitted}=review;
  const layers=visibleLayers(transfer);
  return <div className="min-w-0 space-y-2" data-transfer-contents="">
    <p className="font-semibold [overflow-wrap:anywhere]">{t("devices.chatName")}　{transfer.title}</p>
    <p className={muted}>{t("devices.moveNote")}</p>
    <p className={pre}>{transfer.summary}</p>
    <p className={muted}>{t("devices.contents",{n:chat.messages.length})}</p>
    {omitted>0&&<p className="text-xs bg-amber-50 text-amber-800">{t("devices.skipped",{n:omitted})}</p>}
    <div tabIndex={0} className="max-h-52 divide-y divide-[var(--color-border)] overflow-auto rounded-lg bg-[var(--color-surface)] px-3">
      {chat.messages.map((msg,i)=><div key={i} className="py-2">
        <div className={muted}>{msg.role==="user"?t("devices.you"):"AI"} · {msg.createdAt&&new Date(msg.createdAt).toLocaleString()}</div>
        <p className={pre}>{msg.text}</p>
      </div>)}
    </div>
    {layers&&!!layers.length&&<>
      <div className={muted}>{t("devices.repo")}</div>
      <div className="break-all font-mono text-xs select-text">{transfer.repository}<br/>{transfer.base}</div>
      {layers.map((text,i)=><div key={i}>
        <p className="mb-1 text-xs font-semibold">{t(i?"devices.combined":"devices.staged")}</p>
        <pre tabIndex={0} className={pre+" max-h-52 overflow-auto rounded-lg bg-[var(--color-surface)] p-2 font-mono"}>{text||t("devices.noDiffMove")}</pre>
      </div>)}
    </>}
  </div>;
}

export function MoveEntry({peer}:{peer:LinkedPC}){
  const {t}=useTranslation();
  const [open,setOpen]=useState(false);
  const [summary,setSummary]=useState("");
  const [git,setGit]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [checked,setChecked]=useState(false);
  const [review,setReview]=useState<{item:ReviewedMove;access:string}>();
  const {remind,proposal,suggested,busy:working,outgoing,input}=useMoves();
  const {profile,source}=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const current=ownerContext();
  const title=source?.title??"";
  if(!profile||!source||!activePeer(peer)||!current||current.run.deviceMove||input||outgoing)return null;
  const disabled=busy||working;
  const hint=proposal===current.office.id&&suggested===peer.id;
  const reset=()=>{setReview(undefined);setChecked(false);setError("")};
  async function preview(){
    const c=ownerContext();
    if(!profile||!c?.move?.ready||ownerTarget(c.office)!==source?.target)return;
    reset();setBusy(true);
    try{
      const access=ownerAccess(c.office);
      const changes=git?await readChanges(c.office):undefined;
      if(git&&!changes){setError(t("devices.noChanges"));return}
      const item=await composeMove(c.office,c.run,profile.host,summary,changes);
      if(!item||!access||ownerContext()?.run!==c.run||ownerAccess(c.office)!==access){setError(t("devices.moveFail"));return}
      setReview({item,access});
    }catch(err){console.warn("引き継ぐ発言と差分を準備できませんでした",err instanceof Error?err.name:"preview");setError(t("devices.moveDiffFail"))}
    finally{setBusy(false)}
  }
  async function send(){
    if(!review||!checked||disabled)return;
    setBusy(true);
    try{
      if(!await askUser(t("devices.confirmMove",{title:review.item.transfer.title,peer:peer.label}),{ok:t("devices.moveSend"),cancel:t("devices.cancel")}))return;
      if(!await deliver(peer,review.item,review.access)){setChecked(false);setError(t("devices.moveFail"))}
    }finally{setBusy(false)}
  }
  if(!source.ready)return <div className="space-y-2">
    <p className={muted}>{t(remind?.peer===peer.id?"devices.waitingMove":"devices.moveWait")}</p>
    {remind?.peer===peer.id?<button className={action} onClick={stopReminder}>{t("devices.stopWaiting")}</button>:
      current.run.busy&&<button className={action} onClick={()=>afterReply(peer)}>{t("devices.waitMove")}</button>}
  </div>;
  if(!open)return <button className={hint?primary:action} data-transfer-open="" onClick={()=>setOpen(true)}>
    <ArrowRightLeft size={15}/>{t("devices.canMove")}
  </button>;
  return <section data-transfer-send="" className="min-w-0 space-y-3 rounded-xl border border-[var(--color-border)] p-3">
    <h3 className="font-semibold">{t("devices.moveTitle")}</h3>
    <p className="break-all">{title} → {peer.label}</p>
    <p className={muted}>{t("devices.moveHelp")}</p>
    <label className="block space-y-1.5">
      <span>{t("devices.moveNote")}</span>
      <textarea rows={3} maxLength={4000} value={summary} autoComplete="off" disabled={disabled}
        className="w-full resize-y rounded-lg border border-[var(--color-border)] p-2" placeholder={t("devices.noteSample")}
        onChange={e=>{setSummary(e.target.value);reset()}}/>
    </label>
    <label className={check}><input type="checkbox" data-transfer-git="" disabled={disabled} checked={git}
      onChange={e=>{setGit(e.target.checked);reset()}}/>{t("devices.moveDiff")}</label>
    {git&&<p className={muted}>{t("devices.moveDiffNote")}</p>}
    {review&&<>
      <Contents review={review.item}/>
      <p className={muted}>{t("devices.warning")}</p>
      <label className={check}><input type="checkbox" data-transfer-checked="" checked={checked} disabled={disabled}
        onChange={e=>setChecked(e.target.checked)}/>{t("devices.moveRead")}</label>
    </>}
    {error&&<p role="alert" className="break-words text-xs bg-red-50 text-red-800">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={action} disabled={disabled||!summary.trim()} data-transfer-review="" onClick={()=>void preview()}>{t("devices.previewMove")}</button>
      {review&&<button data-transfer-submit="" className={primary} disabled={disabled||!checked}
        onClick={()=>void send()}><Send size={14}/>{t("devices.moveSend")}</button>}
      <button className={action} disabled={disabled} onClick={()=>{reset();setOpen(false);setSummary("");setGit(false)}}>{t("devices.cancel")}</button>
    </div>
  </section>
}

function Incoming({review,peer}:{review:ReviewedMove;peer:string}) {
  const {t}=useTranslation();
  const state=useMoves();
  const [checked,setChecked]=useState(false);
  const ctx=ownerContext();
  const node=useRef<HTMLElement>(null);
  const ready=!!ctx?.move?.ready&&!ctx.office.worktree;
  useEffect(()=>{node.current?.scrollIntoView({block:"nearest"});node.current?.focus()},[]);
  async function take(){
    if(!checked||!ready||state.busy)return;
    if(await askUser(t("devices.confirmReceive",{peer,title:review.transfer.title}),{ok:t("devices.take"),cancel:t("devices.cancel")}))
      await acceptMove(review);
  }
  return <section tabIndex={-1} ref={node} data-transfer-incoming="" className="space-y-3 rounded-xl border border-[var(--color-accent)] p-3">
    <h3 className="font-semibold">{t("devices.receiveTitle")}</h3>
    <p>{t("devices.from")}　{peer}</p>
    <p className={muted}>{t("devices.receiveHelp")}</p>
    <Contents review={review}/>
    <p className={muted}>{t("devices.here")}</p>
    <p className={pre}>{ctx?.office.workspace} · {ctx&&agentName(ctx.office,leadOf(ctx.office))}</p>
    {review.transfer.patch&&<p>{t("devices.receiveChanges")}</p>}
    {!ready&&<p role="status">{t("devices.needsLocal")}</p>}
    <label className={check}><input type="checkbox" checked={checked} disabled={state.busy} onChange={e=>setChecked(e.target.checked)}/>{t("devices.moveRead")}</label>
    <div className="flex flex-wrap gap-2">
      <button className={primary} data-transfer-accept="" disabled={state.busy||!ready||!checked} onClick={()=>void take()}><Check size={14}/>{t("devices.take")}</button>
      <button className={action} disabled={state.busy} data-transfer-refuse="" onClick={refuseMove}>{t("devices.deny")}</button>
    </div>
  </section>
}

export function MoveNotice() {
  const {t}=useTranslation();
  const {input,notice,folder,proposal}=useMoves();
  if(input)return <Incoming key={input.key} review={input.offer} peer={input.grant.name}/>;
  if(!notice&&!proposal)return null;
  return <div role="status" className="space-y-2 rounded-xl bg-[var(--color-surface)] p-3">
    <button className="float-right p-1" onClick={()=>{clearMoveNotice();stopReminder()}} aria-label={t("common.close")}><X size={15}/></button>
    <p>{notice||t("devices.agentNote")}</p>
    {folder&&<p className={pre}>{t("devices.folderLeft")}　{folder}</p>}
  </div>
}

export function useTransferListener() {
  useEffect(maintainTransfers,[]);
  return useMoves().proposal;
}

export function MovedConversation({office,run,side,create}:{office:Office;run:OfficeRun;side?:ReactNode;create:()=>void}){
  const {t}=useTranslation();
  const {outgoing,uncertain}=useMoves();
  const move=run.deviceMove!;
  const unknown=move.state==="pending"&&(uncertain===move.receipt||outgoing!==move.receipt);
  const [error,setError]=useState(false);
  return <div data-moved-conversation="" className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-3 p-4 text-sm">
    <header className="flex flex-wrap items-center gap-2">
      {side}<h2 className="min-w-0 flex-1 truncate font-semibold">{office.name}</h2>
      <button className={action} onClick={create}>{t("devices.startAnother")}</button>
    </header>
    <div className="space-y-2 rounded-xl bg-[var(--color-surface)] p-3">
      <p role="status">{t(move.state==="received"?"devices.moveDone":"devices.movePending",{peer:move.peer})}</p>
      {unknown&&<>
        <p className="bg-amber-50 text-amber-800">{t("devices.notConfirmed")}</p>
        {outgoing===move.receipt&&<button className={action} onClick={()=>void checkDelivery(move.receipt)}>{t("devices.retryReceipt")}</button>}
        <button className={action} onClick={async()=>{
          if(await askUser(t("devices.confirmUnlock")))setError(!releaseUnknown(move.receipt));
        }}>{t("devices.unlock")}</button>
      </>}
      {error&&<p role="alert">{t("devices.moveFail")}</p>}
    </div>
    <article className="min-h-0 flex-1 space-y-3 overflow-y-auto p-1 select-text" tabIndex={0} aria-label={t("devices.older")}>
      {run.importedChat?.messages.map((line,i)=><p key={i} className={pre}>{line.role==="user"?t("devices.you"):"AI"}　{line.text}</p>)}
      {run.log.map(line=><section key={line.id} className="space-y-1">
        <h3 className={muted}>{line.kind==="boss"?t("devices.you"):line.kind==="system"?"UNICREW":agentName(office,office.staff.find(s=>s.id===line.staffId))}</h3>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{line.text}</p>
      </section>)}
      {Object.entries(run.threads??{}).map(([id,rows])=><details key={id}>
        <summary>{agentName(office,office.staff.find(s=>s.id===id))}</summary>
        {rows.map(line=><p key={line.id} className={pre+" mt-3"}>{line.text}</p>)}
      </details>)}
    </article>
  </div>
}
