"use client";

import {useEffect,useState,useSyncExternalStore} from "react";
import {useTranslation} from "@/lib/i18n";
import {activePeer} from "@/lib/office/device-move";
import {acceptTopic,checkGroup,declineTopic,dismissTopic,maintainTopics,prepareTopic,sendGroup,topics,watchTopics} from "@/lib/office/device-topic";
import {ownerContext,ownerStatus,type LinkedPC} from "@/lib/office/owner-link";
import {arrangement} from "@/lib/office/conversation-list";

const useTopics=()=>useSyncExternalStore(watchTopics,topics,topics);
const button="min-h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-3 py-2 text-xs font-medium text-[var(--color-text)] disabled:opacity-50";
const primary=button+" !border-transparent !bg-[var(--color-accent)] !text-white";
const muted="text-xs leading-5 text-[var(--color-muted)]";

export function TopicEntry({peer}:{peer:LinkedPC}){
  const {t}=useTranslation();
  const {incoming,sent,busy,proposal}=useTopics();
  const current=ownerContext();
  const [name,setName]=useState(()=>current&&arrangement(current.office).value.topic||"");
  const [failed,fail]=useState(false);
  if(!current||!activePeer(peer)||incoming||sent||proposal||ownerStatus().profile?.limits?.remote!=="control")return null;
  return <details data-device-topic="" className="text-xs">
    <summary className="cursor-pointer py-1 font-medium">{t("deviceTopic.title")}</summary>
    <div className="grid gap-2 pt-2">
      <p className={muted}>{t("deviceTopic.hint")}</p>
      <label>{t("deviceTopic.name")}
        <input autoComplete="off" maxLength={32} className="mt-1 block min-h-9 w-full rounded-lg border bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-2 text-sm"
          value={name} disabled={busy} onChange={e=>{setName(e.target.value);fail(false)}}/>
      </label>
      {failed&&<p role="alert">{t("deviceTopic.why")}</p>}
      <button type="button" className={button} data-topic-send="" disabled={busy||!!ownerStatus().busy||!name.trim()}
        onClick={()=>{
          const plan=prepareTopic(peer,name.trim());
          if(plan)void sendGroup(plan);else fail(true);
        }}>{t("deviceTopic.send")}</button>
    </div>
  </details>
}

export function useTopicListener(){useEffect(maintainTopics,[])}
export function TopicNotice(){
  const {t}=useTranslation();
  const {incoming,sent,notice,busy,proposal,uncertain}=useTopics();
  const item=incoming??sent??proposal;

  if(!item&&!notice)return null;
  const locked=busy||!!ownerStatus().busy;
  return <section className="space-y-2 rounded-xl bg-sky-50 p-3 text-sky-950 [overflow-wrap:anywhere]" data-topic-notice={notice??"review"}>
    {item&&<>
      <p className="font-semibold">{incoming?t("deviceTopic.confirm",{pc:incoming.pc}):proposal?t("deviceTopic.propose"):t("deviceTopic.wait",{pc:item.pc})}</p>
      <p>{t("deviceTopic.pair",{name:item.name,id:item.group.slice(0,8),chat:item.chat})}</p>
      {proposal&&<p><bdi>{proposal.pc}</bdi> · {t("deviceTopic.hint")}</p>}
      <p className="text-xs">{t("topic.local")}</p>
      {uncertain&&<p role="alert">{t("deviceTopic.unknown")}</p>}
      <div className="flex flex-wrap gap-2">
        {sent?<button type="button" className={button} data-topic-check="" disabled={locked} onClick={()=>void checkGroup(sent)}>{t("deviceTopic.check")}</button>:<>
          <button type="button" className={button} data-topic-decline="" disabled={locked} onClick={incoming?declineTopic:dismissTopic}>{t("common.cancel")}</button>
          {incoming&&<button type="button" className={primary} data-topic-add="" disabled={locked} onClick={()=>void acceptTopic(incoming)}>{t("deviceTopic.add")}</button>}
          {proposal&&<button type="button" className={primary} data-topic-send="" disabled={locked} onClick={()=>void sendGroup(proposal)}>{t("deviceTopic.send")}</button>}
        </>}
      </div>
    </>}
    {notice&&<><p role="status">{t("deviceTopic."+notice)}</p>
      <button type="button" className={button} disabled={locked} onClick={dismissTopic}>{t("common.close")}</button></>}
  </section>
}
