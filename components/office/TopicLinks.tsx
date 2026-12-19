"use client";

import {useEffect,useRef,useState} from "react";
import {t,useTranslation,type Locale} from "@/lib/i18n";
import type {AppSettings} from "@/lib/types";
import {revise,type Revision} from "@/lib/office/conversation-list";
import {checkWatches,githubAllowed,type Notice} from "@/lib/office/topic-watch";
import {hereLinks,linkId,putLink,withoutLink,type TopicLink} from "@/lib/office/topic-links";
import {topicName,topicPath} from "@/lib/office/github-topic";
import type {Office} from "@/lib/office/types";

export function usePullWatches(settings:AppSettings,hydrated:boolean,locale:Locale,notify:(message:string)=>void){
  const show=useRef(notify);
  show.current=notify;
  const enabled=githubAllowed(settings);
  useEffect(()=>{
    if (!hydrated) return;
    let live=true;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const changed:Notice=(name,number,reason)=>show.current(t("topicWatch.summary",{name,number,notice:t("topicWatch."+reason,locale)},locale));
    const run=async()=>{
      if(!live) return;
      try {
        if(navigator.locks) await navigator.locks.request("unicrew.pr-watches",{ifAvailable:true},async lock=>{
          if(lock && live) await checkWatches(locale,changed,()=>live);
        });
      }catch{console.warn("PRの確認を開始できませんでした");}
      finally{if (live && enabled) timer=setTimeout(run,120000);}
    };
    timer=setTimeout(run,enabled?12000:0);
    return ()=>{live=false;if(timer!==undefined)clearTimeout(timer);};
  },[enabled,hydrated,locale]);
}

export function TopicLinks({office,repo,linked,visit}:{office:Office;repo:string;linked:Revision;visit:(url:string)=>void}){
  const {t}=useTranslation();
  const [remove,setRemove]=useState<TopicLink>();
  const [error,setError]=useState(false);
  const items=hereLinks(office,linked.value,repo);
  if (!items.length)return null;
  return <details className="rounded-lg border border-slate-200 p-2 text-xs" data-topic-links="">
    <summary className="cursor-pointer font-semibold">{t("topicWatch.links",{count:items.length})}</summary>
    {items.map((link)=><div key={linkId(link)} className="mt-2 border-t pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <button className="text-indigo-800 underline" type="button" onClick={()=>visit(topicPath(repo,link))}>{topicName(link)}</button>
        <span>{t("topicWatch."+link.state)}</span>
        {link.watch && <><span>{t("topicWatch.watching")}</span>
          <button type="button" className="rounded border px-2 py-1" onClick={()=>setError(!revise(linked,putLink(linked.value,{...link,watch:undefined})))}>{t("topicWatch.stop")}</button></>}
        {link.notice && <span>{t("topicWatch."+link.notice)}</span>}
        <button type="button" className="ml-auto rounded border px-2 py-1" onClick={()=>setRemove(link)}>{t("topicWatch.unlink")}</button>
      </div>
      {link.guide && <details className="mt-1">
        <summary className="cursor-pointer">{t("topicWatch.guide")} · {link.guide.head.slice(0,10)}</summary>
        {link.guide.head!==link.head && <p>{t("topicWatch.stale")}</p>}
        <pre dir="auto" className="mt-1 whitespace-pre-wrap font-sans">{link.guide.text}</pre>
      </details>}
      {remove===link && <div className="mt-1 flex flex-wrap items-center gap-2">
        <span>{t("topicWatch.confirmRemove")}</span>
        <button type="button" className="rounded border px-2 py-1" onClick={()=>setRemove(undefined)}>{t("common.cancel")}</button>
        <button type="button" className="rounded border px-2 py-1" onClick={()=>{
          setError(!revise(linked,withoutLink(linked.value,link)));setRemove(undefined);
        }}>{t("topicWatch.unlink")}</button></div>}
    </div>)}
    {error && <p role="alert">{t("topicWatch.saveFailed")}</p>}
  </details>;
}
