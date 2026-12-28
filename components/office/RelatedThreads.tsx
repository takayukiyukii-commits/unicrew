"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownRight, MessagesSquare, MessageSquare } from "lucide-react";
import { activity, arrangement, category, listChange, listTitle, storedActivity } from "@/lib/office/conversation-list";
import { relatedConversations } from "@/lib/office/side-history";
import { useOfficeT } from "@/lib/office/i18n";
import { staffDisplayName } from "@/lib/office/job-name";
import { RUN_SAVED } from "@/lib/office/store";
import type { Office, OfficeRun } from "@/lib/office/types";
import type { AppSettings } from "@/lib/types";
import { AgentIcon } from "./AgentIcon";

export type ThreadNavigation = {
  offices: Office[];
  active: boolean;
  remember: (active: boolean) => void;
  open?: (target: Office, member?: string) => void;
};

export function RelatedThreads({office,run,selected,nav,settings}:{
  office:Office; run:OfficeRun; selected?:string; nav:ThreadNavigation; settings:AppSettings;
}) {
  const { t, locale } = useOfficeT();
  const list = useRef<HTMLElement>(null);
  const [revision, setRevision] = useState(0);
  const family = useMemo(()=>relatedConversations(office,nav.offices),[office,nav.offices]);
  useEffect(()=>{
    const refresh=()=>setRevision(n=>n+1);
    const saved=(event:Event)=>{
      const id=(event as CustomEvent).detail;
      if (id!==office.id && family.some(row=>row.office.id===id)) refresh();
    };
    window.addEventListener("storage",refresh);
    window.addEventListener(listChange,refresh);
    window.addEventListener(RUN_SAVED,saved);
    return ()=>{
      window.removeEventListener("storage",refresh);
      window.removeEventListener(listChange,refresh);
      window.removeEventListener(RUN_SAVED,saved);
    };
  },[office,family]);
  // 文字が届くたびに隣の会話の保存内容を読み直さない。表示だけで接続・再開・既読化もしない。
  const snapshot=useMemo(()=>({revision,items:family.map(({office:item,depth})=>({
    item,depth,meta:arrangement(item).value,stored:item===office?null:storedActivity(item),
  }))}),[office,family,revision]);
  const members=office.staff.filter(s=>!s.lead && (s.id===selected || run.threads?.[s.id]?.length ||
    ["working","waiting"].includes(run.staff[s.id]?.status)));
  return <nav className="crew-related" aria-label={t("family.title")} ref={list}
    onKeyDown={e=>{
      if (e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.nativeEvent.isComposing) return;
      const rows=Array.from(list.current!.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const i=rows.indexOf(e.target as HTMLButtonElement);
      if(i<0) return;
      const next=e.key==="Home"?0:e.key==="End"?rows.length-1:e.key==="ArrowDown"?i+1:e.key==="ArrowUp"?i-1:null;
      if(next!==null) { e.preventDefault(); rows[Math.max(0,Math.min(rows.length-1,next))]?.focus(); }
    }}>
    {snapshot.items.map(({item,depth,meta,stored})=>{
      const state=stored??activity(office,run);
      if(item!==office && category(state,meta,settings,Date.now(),item)==="hidden") return null;
      const Icon=depth?(item.sideOrigin?.fork?CornerDownRight:MessageSquare):MessagesSquare;
      return <button type="button" key={item.id} data-related={item.id} disabled={!nav.open}
        aria-current={item===office&&!selected?"page":undefined} onClick={()=>nav.open?.(item)}>
        <Icon size={15} aria-hidden />
        <span><bdi>{listTitle(item,state)??t("project.new")}</bdi>
        <small>{t(depth?(item.sideOrigin?.fork?"family.fork":"family.side"):"family.main")}
        {state.attention&&" · "+t(state.attention==="waiting"?"status.waiting":"status.working")}</small></span>
        {meta.unread&&<strong>{t("family.unread")}</strong>}
      </button>;
    })}
    {!!members.length&&<h4>{t("family.members")}</h4>}
    {members.map(member=>{
      const state=run.staff[member.id]?.status;
      return <button type="button" key={member.id} data-related-member={member.id} disabled={!nav.open}
        aria-current={selected===member.id?"page":undefined} onClick={()=>nav.open?.(office,member.id)}>
        <AgentIcon provider={member.provider}/>
        <span><bdi>{staffDisplayName(office,run,member,locale)}</bdi>
        <small>{state==="working"||state==="waiting"?t(state==="working"?"status.working":"status.waiting"):t("family.direct")}</small></span>
      </button>;
    })}
    {snapshot.items.length<=1&&<p>{t("family.help")}</p>}
  </nav>;
}
