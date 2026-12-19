"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import { apiIssue, cancelReviewed, invokeReviewed, serviceLabel, voiceService,
  type AudioRoute, type ReadRoute } from "@/lib/reviewed-api";

const button="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[13px] disabled:opacity-50";
const primary=button+" font-semibold underline underline-offset-2";
const panel="m-auto w-[30rem] max-w-[calc(100vw-24px)] max-h-[90dvh] overflow-y-auto space-y-3 rounded-2xl p-4 bg-[var(--color-panel)] text-[var(--color-text)] text-sm shadow-xl backdrop:bg-black/25 [overflow-wrap:anywhere]";
type Recording={kind:"send";blob:Blob;route:AudioRoute|"runner"}|{kind:"result";text:string;label:string;send:boolean};

function Recorded({item,finish}:{item:Recording;finish:(ok:boolean)=>void}) {
  const {t}=useTranslation();
  const ref=useRef<HTMLDialogElement>(null);
  const [url,setUrl]=useState("");
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState(false);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    const timer=window.setTimeout(()=>finish(false),item.kind==="send"?360_000:180_000);
    return ()=>{dialog.close();window.clearTimeout(timer);};
  },[item,finish]);
  useEffect(()=>{
    if(item.kind!=="send")return;
    const url=URL.createObjectURL(item.blob);
    setUrl(url);
    return ()=>URL.revokeObjectURL(url);
  },[item]);

  return <dialog ref={ref} className={panel} data-voice-review={item.kind} aria-label={t("paid.check")}
    onCancel={e=>{e.preventDefault();finish(false);}}>
    {item.kind==="send"?<>
      <h2 className="text-base font-semibold">{t("paid.check")}</h2>
      <p className="font-medium">{item.route==="runner"?"RUNner → UNIHUB → OpenAI":serviceLabel(item.route)}</p>
      <p>{t(item.route==="runner"?"paid.runner":"paid.recording")}</p>
      {url&&<audio className="w-full" controls preload="auto" src={url} onCanPlay={()=>setLoaded(true)}
        onError={()=>{setError(true);setLoaded(false);}}/>}
      {error&&<p role="alert">{t("paid.audioError")}</p>}
    </>:<>
      <h2 className="text-base font-semibold">{t("paid.checkResult")}</h2>
      <p>{t(item.send?"paid.targetSend":"paid.targetInsert",{target:item.label})}</p>
      <div className="max-h-60 overflow-auto whitespace-pre-wrap select-text rounded-lg bg-[var(--color-surface)] p-3" dir="auto">{item.text}</div>
    </>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" data-cancel-voice="" className={button} onClick={()=>finish(false)}>{t("common.cancel")}</button>
      <button type="button" data-confirm-voice="" className={primary} disabled={item.kind==="send"&&!loaded}
        onClick={()=>finish(true)}>{t(item.kind==="send"?"paid.transcribe":item.send?"paid.sendText":"paid.insert")}</button>
    </div>
  </dialog>;
}

export function useRecordingReview(){
  const [item,setItem]=useState<Recording|null>(null);
  const pending=useRef<((ok:boolean)=>void)|null>(null);
  const alive=useRef(true);
  useEffect(()=>{
    alive.current=true;
    return ()=>{alive.current=false;pending.current?.(false);pending.current=null;};
  },[]);
  const review=useCallback((input:Recording)=>new Promise<boolean>((resolve)=>{
    if(!alive.current||pending.current){resolve(false);return;}
    pending.current=resolve;
    setItem(input);
  }),[]);
  const finish=useCallback((ok:boolean)=>{
    const next=pending.current;
    pending.current=null;
    setItem(null);
    // 送信先の再確認は、この窓が閉じてから行う。
    if(next)window.setTimeout(()=>next(ok&&alive.current),0);
  },[]);
  return {review,dialog:item?<Recorded item={item} finish={finish}/>:null};
}

export function CloudReader({text,route,voice,close}:{
  text:string;route:ReadRoute;voice:string;close:()=>void;
}){
  const {t}=useTranslation();
  const ref=useRef<HTMLDialogElement>(null);
  const playing=useRef<HTMLAudioElement>(null);
  const id=useRef("");
  const [draft,setDraft]=useState(text);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [audio,setAudio]=useState("");
  const len=Array.from(draft).length;
  useLayoutEffect(()=>{
    const el=ref.current!;
    el.showModal();
    return ()=>{
      el.close();
      const job=id.current;
      id.current="";
      if(job)void cancelReviewed(job).catch(()=>console.warn("読み上げの停止を確認できませんでした"));
    };
  },[]);
  useEffect(()=>{
    const player=playing.current;
    return ()=>{player?.pause();};
  },[audio]);
  function current(){
    const settings=loadSettings();
    const service=voiceService(settings);
    return settings.readAloud===true&&service.reader===route&&service.voice===voice;
  }
  async function send(){
    if(id.current||!draft.trim()||len>4000||audio)return;
    const job=crypto.randomUUID();
    id.current=job;setBusy(true);setError("");
    try{
      const result=await invokeReviewed(job,route,draft,voice,()=>id.current===job&&current());
      if(id.current!==job)return;
      if(!current())throw Error("API_CANCELLED");
      setAudio("data:audio/mpeg;base64,"+result.audio);
    }catch(e){if(id.current===job)setError(apiIssue(e));}
    finally{if(id.current===job){id.current="";setBusy(false);}}
  }
  return <dialog ref={ref} className={panel} data-cloud-reader="" aria-label={t("paid.reader")}
    onCancel={e=>{e.preventDefault();close();}}>
    <h2 className="text-base font-semibold">{t("paid.reader")}</h2>
    <p>{serviceLabel(route)} · {voice}</p>
    <p className="text-xs">{t("paid.readInfo")}</p>
    <textarea value={draft} rows={7} className="w-full resize-y rounded-lg bg-[var(--color-surface)] p-3" disabled={busy||!!audio}
      aria-label={t("paid.text")} onChange={e=>setDraft(e.target.value)} />
    {len>4000&&<p role="alert">{t("paid.tooLong")}</p>}
    {audio&&<audio data-voice-player="" ref={playing} className="w-full" controls src={audio} onError={()=>setError("paid.audioError")}/>}
    {error&&<p role="alert">{t(error)}</p>}
    {busy&&<p role="status">{t("paid.wait")}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" data-close-reader="" className={button} onClick={close}>{t(busy?"paid.stop":"common.close")}</button>
      {!busy&&!audio&&<button type="button" data-send-reading="" className={primary}
        disabled={!draft.trim()||len>4000} onClick={()=>void send()}>{t("paid.synthesize")}</button>}
    </div>
  </dialog>;
}
