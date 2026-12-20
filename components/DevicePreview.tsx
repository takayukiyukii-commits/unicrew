"use client";
import { useEffect,useState,useSyncExternalStore } from "react";
import { useTranslation } from "@/lib/i18n";
import { activePeer } from "@/lib/office/device-move";
import { clearPage,localPages,maintainPages,pageState,preparePage,publishPage,requestPage,watchPage,type Picture } from "@/lib/office/device-preview";
import type { Grant,LinkedPC } from "@/lib/office/owner-link";

const button="min-h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-3 py-2 text-xs font-medium text-[var(--color-text)] disabled:opacity-50";
const primary=button+" !border-transparent !bg-[var(--color-accent)] !text-white";
const hint="text-xs leading-5 text-[var(--color-muted)]";
function usePage(){return useSyncExternalStore(watchPage,pageState,pageState)}
export function usePageListener(){useEffect(maintainPages,[])}

function Photo({value}:{value:Picture}){
  const {t}=useTranslation();
  const [zoom,setZoom]=useState(false);
  const title=t("pageShare.photo",{port:String(value.port)});
  return <figure className="min-w-0 space-y-2" data-page-proof="">
    <figcaption className="flex flex-wrap items-center justify-between gap-2">
      <strong>{title}</strong>
      <button className={button} aria-pressed={zoom} onClick={()=>setZoom(!zoom)}>{t(zoom?"pageShare.fit":"pageShare.zoom")}</button>
    </figcaption>
    <div className="max-h-[48vh] overflow-auto rounded-lg border border-[var(--color-border)] bg-white">
      {/* 確認した画像をその場で表示する。外部の変換サービスへ送らない。 */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={zoom?"max-w-none":"mx-auto max-w-full"} src={"data:image/jpeg;base64,"+value.image} alt={title}/>
    </div>
  </figure>;
}

export function PageSource({grant}:{grant:Grant}){
  const {t}=useTranslation();
  const {busy,published,sample,note,received}=usePage();
  const [origins,setOrigins]=useState(localPages);
  const [chosen,choose]=useState("");
  const [mobile,setMobile]=useState(false);
  const id=grant.id;
  if(grant.state!=="active"||grant.access!=="transfer")return null;
  const page=published??sample;
  return <details data-port-source="" className="min-w-0 text-xs" onToggle={e=>{
    if(e.currentTarget.open)setOrigins(localPages());
  }}>
    <summary className="cursor-pointer py-1 font-medium">{t("pageShare.title")}</summary>
    <div className="grid min-w-0 gap-2 py-2">
      {page?.grant===id?<><Photo value={page.picture}/>
        <p className={hint} dir="auto">{page.origin}/</p>
        <p className={hint} role="status">{t(published?"pageShare.wait":"pageShare.review",{name:grant.name})}</p>
        <div className="flex flex-wrap gap-2">
          {sample&&<button className={primary} data-page-send="" disabled={!!busy} onClick={()=>void publishPage(sample)}>{t("pageShare.send")}</button>}
          <button className={button} data-page-clear="" disabled={!!busy} onClick={clearPage}>{t(published?"pageShare.stop":"pageShare.discard")}</button>
        </div>
      </>:page||received?<p className={hint}>{t("pageShare.other")}</p>:<>
        <p className={hint}>{t("pageShare.hint")}</p>
        {origins.length?<><label className="grid gap-1">{t("pageShare.which")}
          <select data-page-origin="" className="min-h-9 w-full min-w-0 rounded-lg border bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-2" disabled={!!busy}
            value={chosen} onChange={e=>choose(e.target.value)}>
            <option value="">{t("pageShare.choose")}</option>
            {origins.map(site=><option value={site} key={site}>{site}/</option>)}
          </select>
        </label>
        <label className="flex items-start gap-2"><input type="checkbox" data-page-mobile="" checked={mobile}
          onChange={e=>setMobile(e.target.checked)} disabled={!!busy}/>{t("pageShare.mobile")}</label>
        <button className={button} data-page-read="" disabled={!!busy||!origins.includes(chosen)}
          onClick={()=>void preparePage(grant,chosen,mobile)}>{t("pageShare.read")}</button>
        </>:<p>{t("pageShare.none")}</p>}
      </>}
      {busy===id&&<p role="status">{t("devices.working")}</p>}
      {note?.id===id&&<p role="status" data-page-note={note.message}>{t("pageShare."+note.message)}</p>}
    </div>
  </details>
}

export function PageReceiver({peer}:{peer:LinkedPC}){
  const {t}=useTranslation();
  const {busy,published,sample,note,received}=usePage();
  if(!activePeer(peer))return null;
  const own=received?.peer.link===peer.link?received:undefined;
  return <details data-port-receive="" className="min-w-0 text-xs">
    <summary className="cursor-pointer py-1 font-medium">{t("pageShare.receive")}</summary>
    <div className="grid min-w-0 gap-2 pt-2">
      {own?<><Photo value={own.picture}/>
        <p className={hint}>{t("pageShare.memory")}</p>
        <button className={button} data-page-close="" onClick={clearPage}>{t("pageShare.erase")}</button>
      </>:published||sample||received?<p className={hint}>{t("pageShare.other")}</p>:<>
        <p className={hint}>{t("pageShare.how",{name:peer.label})}</p>
        <button className={button} data-page-fetch="" disabled={!!busy}
          onClick={()=>void requestPage(peer)}>{t(busy===peer.link?"devices.working":"pageShare.fetch")}</button>
      </>}
      {note?.id===peer.link&&<p role="status" data-page-note={note.message}>{t("pageShare."+note.message)}</p>}
    </div>
  </details>
}
