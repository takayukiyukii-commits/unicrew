"use client";

import {useEffect,useState,useSyncExternalStore} from "react";
import {useTranslation} from "@/lib/i18n";
import {boardState,cancelGuest,declineComment,inviteGuest,latestReport,maintainBoard,publishBoard,watchBoard} from "@/lib/office/guest-board";
import {onOwnerChange,ownerStatus,type Grant} from "@/lib/office/owner-link";

const button="min-h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-3 py-2 text-xs font-medium text-[var(--color-text)] disabled:opacity-50";
const primary=button+" !border-transparent !bg-[var(--color-accent)] !text-white";
const muted="text-xs leading-5 text-[var(--color-muted)]";
const content="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[13px] leading-5 select-text";
const useBoard=()=>useSyncExternalStore(watchBoard,boardState,boardState);
const useOwner=()=>useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
export function useGuestListener(){useEffect(maintainBoard,[])}

export function GuestInvite(){
  const {t}=useTranslation();
  const {profile,busy,share}=useOwner();
  const {invitation,busy:saving,problem}=useBoard();
  const [copied,copy]=useState<string>();
  if(!share||profile?.phase!=="live"||!profile.limits?.outside||profile.limits.remote!=="control"||
    profile.grants.some(g=>g.access==="guest"))return null;
  return <details className="rounded-xl border border-[var(--color-border)] p-3" data-guest-invite="" open={!!invitation||undefined}>
    <summary className="cursor-pointer font-medium">{t("guest.invite")}</summary>
    <div className="mt-2 space-y-2">
      <p className={muted}>{t("guest.brief")}</p>
      {invitation?<>
        <div className="break-all text-xs select-all" data-guest-address="">{invitation.url}</div>
        <button type="button" className={button} disabled={saving} onClick={async()=>{
          try{await navigator.clipboard.writeText(invitation.url);copy(t("devices.copied"))}
          catch{copy(t("devices.problem"))}
        }}>{copied||t("devices.copy")}</button>
        <p className={muted}>{t("guest.number")}</p>
        <p className="select-all text-xl font-semibold tracking-widest" data-guest-code="">{invitation.code}</p>
        <button type="button" className={button} data-guest-cancel="" disabled={!!busy||saving}
          onClick={()=>void cancelGuest()}>{t("guest.cancel")}</button>
      </>:<button type="button" className={button} data-guest-open="" disabled={!!busy||saving}
        onClick={()=>{copy(undefined);void inviteGuest()}}>{t("guest.make")}</button>}
      {problem&&<p role="alert">{t(problem)}</p>}
    </div>
  </details>
}

export function GuestBoard({grant}:{grant:Grant}){
  const {t}=useTranslation();
  const {board,busy,problem}=useBoard();
  const owner=useOwner();
  const [draft,write]=useState("");
  const pending=board?.id===grant.id?board.pending:undefined;
  const lines=board?.id===grant.id?board.lines:[];
  const locked=busy||!!owner.busy;
  if(!owner.share||owner.profile?.limits?.remote!=="control"||!owner.profile.limits.outside||grant.access!=="guest")return null;
  return <div className="space-y-3 border-t border-[var(--color-border)] pt-3" data-guest-board="">
    <p className={muted}>{t("guest.clue")}</p>
    {pending&&<div className="space-y-2 rounded-xl bg-sky-50 p-3 text-sky-950" data-guest-request="">
      <p className="font-medium">{t("guest.new")}</p>
      <p className={content} dir="auto">{pending.text}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={locked} data-guest-refuse=""
          onClick={()=>declineComment(pending.receipt)}>{t("guest.skip")}</button>
        <button type="button" className={primary} disabled={locked} data-guest-show=""
          onClick={()=>void publishBoard(grant,pending.text,pending.receipt)}>{t("guest.show")}</button>
      </div>
    </div>}
    {!!lines.length&&<ol className="max-h-64 space-y-3 overflow-auto" data-guest-shown="">
      {lines.map(line=><li key={line.id} className="rounded-lg bg-[var(--color-surface)] p-2">
        <bdi className={muted}>{line.role==="host"?t("guest.you"):grant.name}</bdi>
        <p className={content} dir="auto">{line.text}</p>
      </li>)}
    </ol>}
    <label className="block">{t("guest.enter")}
      <textarea className="mt-1 block w-full rounded-lg border bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] p-2" rows={4} maxLength={4000}
        value={draft} autoComplete="off" onChange={e=>write(e.target.value)} disabled={locked} data-guest-draft=""/>
    </label>
    {problem&&<p role="alert">{t(problem)}</p>}
    <div className="flex flex-wrap gap-2">
      {!draft&&latestReport()&&<button type="button" className={button} disabled={locked} data-guest-insert=""
        onClick={()=>write(latestReport()??"")}>{t("guest.insert")}</button>}
      <button type="button" className={primary} data-guest-publish="" disabled={locked||!draft.trim()} onClick={async()=>{
        if(await publishBoard(grant,draft))write(value=>value===draft?"":value)
      }}>{t("guest.review")}</button>
    </div>
  </div>
}
