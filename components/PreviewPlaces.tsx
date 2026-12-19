"use client";
import { useEffect, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { activeServices,clearPlaces,NEW_SERVICE,places } from "@/lib/preview-places";
import type { BrowserProfile } from "@/lib/web-address";

export default function PreviewPlaces({folder,profile,visit}:{folder:string;profile:BrowserProfile;visit:(url:string)=>void}) {
  const {t}=useTranslation();
  const [version,refresh]=useState(0);
  const [state,set]=useState(()=>places(folder,profile));
  const [active,setActive]=useState<string[]>([]);
  const [error,failed]=useState(false);
  const [pending,waiting]=useState(false);
  useEffect(()=>{
    const change=()=>refresh(n=>n+1);
    window.addEventListener(NEW_SERVICE,change);
    return ()=>window.removeEventListener(NEW_SERVICE,change);
  },[]);
  useEffect(()=>{
    let current=true;
    const next=places(folder,profile);
    set(next);
    setActive([]);
    failed(false);
    waiting(!!next.origins.length);
    void activeServices(next.origins).then(rows=>{if(current)setActive(rows);},
      ()=>{if(current)failed(true);}).finally(()=>{if(current)waiting(false);});
    return ()=>{current=false;};
  },[folder,profile,version]);
  if(profile==="private")return null;
  const list=(rows:string[])=>rows.map(url=><button key={url} type="button" dir="ltr" data-web-place=""
    onClick={()=>visit(url)} className="block w-full rounded-md px-2 py-1.5 text-start text-[var(--crew-focus,var(--color-accent))] hover:underline">
    <bdi className="break-all">{url}</bdi>
  </button>);
  return <section data-web-places="" className="w-full max-w-xl space-y-2 rounded-lg border border-[var(--color-border)] p-3 text-left text-xs">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-semibold">{t("web.services")}</h3>
      <button type="button" data-web-refresh-places="" className="shrink-0 underline" disabled={pending} onClick={()=>refresh(n=>n+1)}>{t("web.serviceRefresh")}</button>
    </div>
    {active.length?<div data-live-sites="">{list(active)}</div>:<p role="status">{t(error?"web.servicesFailed":pending?"web.servicesLoading":"web.noService")}</p>}
    <p>{t("web.localScope")}</p>
    {!!state.recent.length&&<><h3 className="font-semibold">{t("web.recent")}</h3>
      <div data-recent-pages="">{list(state.recent)}</div></>}
    {(!!state.origins.length||!!state.recent.length)&&<button type="button" data-web-forget-places="" className="underline"
      onClick={()=>{clearPlaces(folder,profile);refresh(n=>n+1);}}>{t("web.clearPlaces")}</button>}
  </section>;
}
